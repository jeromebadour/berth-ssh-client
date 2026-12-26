package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path"
	"strings"
	"sync"
	"syscall"
	"time"

	"sshapp/engine/internal/frame"
	"sshapp/engine/internal/link"
	"sshapp/engine/internal/sftp"
)

// What main may ask about a box's files, and what comes back. One channel of the link carries all of it, so a
// listing of a folder with thousands of files never holds up what is typed in the same tab.
//
// Every ask carries its own number and every page says which ask it belongs to, because a person moving quickly
// through folders leaves earlier listings still arriving: the window keeps the newest and drops the rest, and
// an ask that is given up is stopped here rather than read to its end for nobody.
type fileAsk struct {
	ID   uint64 `json:"id"`
	Do   string `json:"do"`   // "list", "stat", "space", "read", "get", "put", "hash", "cancel"
	Path string `json:"path"` // the folder or file it is about
	// "get" only, and main's own: a tab's view never names a place on the PC (plan B2.7). Main works out the
	// folder everything lands in and the one name this file may land under, and the engine takes both as
	// given, checking only that the name really is a name and nothing else.
	Into    string `json:"into,omitempty"`
	Name    string `json:"name,omitempty"`
	Replace bool   `json:"replace,omitempty"`
	// "get" and "put": take up what a broken transfer left where it stopped, rather than starting again.
	Resume bool `json:"resume,omitempty"`
	// "put" only, and main's own: the whole path of the file on the PC to send. A view never names one.
	From string `json:"from,omitempty"`
	// "delete" only: remove it outright instead of moving it into a trash, which is the only thing that can
	// be done on a disk that cannot hold one. The engine does not take this on trust: it looks for a trash
	// first and refuses to delete forever anywhere one could have been made (his, 2026-11-22).
	Forever bool `json:"forever,omitempty"`
}

type filePage struct {
	ID    uint64    `json:"id"`
	Rows  []fileRow `json:"rows,omitempty"`
	Data  string    `json:"data,omitempty"`  // "read": a piece of a file, base64, in order from its start
	More  bool      `json:"more,omitempty"`  // "read": the file goes on past what was read
	Done  bool      `json:"done,omitempty"`  // this ask is finished, whether it gave rows or not
	Error string    `json:"error,omitempty"` // why it stopped, in words for the window to show
	// The whole of what went wrong, in the words of whatever said so, capped and stripped of anything a
	// terminal would act on. A failure that can only say "failed" tells nobody anything, which is the one
	// thing this app must never do; the window shows this as what it is, text from somewhere else.
	Detail string      `json:"detail,omitempty"`
	Where  string      `json:"where,omitempty"` // "list": the folder as the box itself names it
	Space  *spaceShown `json:"space,omitempty"`
	Attrs  *fileRow    `json:"attrs,omitempty"` // "stat": what one path is
	// "get": how it is going and how it ended.
	Got       uint64   `json:"got,omitempty"`       // bytes written to the PC so far
	Of        uint64   `json:"of,omitempty"`        // how big the box said the file is
	Landed    string   `json:"landed,omitempty"`    // the name it was given on the PC, once it is really there
	Mark      string   `json:"mark,omitempty"`      // "checked", "changed" or "not-checked": what its hash proved
	MarkWhy   string   `json:"markWhy,omitempty"`   // why it could not be checked, where it could not
	Replaced  bool     `json:"replaced,omitempty"`  // "put": it went in over a file that was already there
	There     *fileRow `json:"there,omitempty"`     // "put": what is already at that name on the box
	Hash      string   `json:"hash,omitempty"`      // "hash": the box's own hash of the file, as it printed it
	Which     string   `json:"which,omitempty"`     // "hash": which hash it is
	ResumedAt uint64   `json:"resumedAt,omitempty"` // a transfer taken up again: how much was already there
	Trashed   *trashed `json:"trashed,omitempty"`   // "delete" and "restore": the one thing that moved
	Forever   bool     `json:"forever,omitempty"`   // "delete": it was removed outright, not moved
	// "cantrash": whether this disk can hold no trash. A pointer, because the answer has to be able to be
	// no. As a plain bool it was left out of the page whenever it was false, so the window heard "this disk
	// has no trash" and never once heard the opposite: after one folder on a disk without one, every delete
	// anywhere on the box went on asking the forever question, and the engine refused every one of them
	// because that disk could keep a trash perfectly well. He would have been unable to delete anything
	// until he restarted the tab. Only the answer to cantrash carries it; every other page leaves it out.
	NoTrash *bool     `json:"noTrash,omitempty"`
	Trash   []trashed `json:"trash,omitempty"` // "trash": what is in it now, newest first
	// "empty": how many things went. A pointer for the same reason as NoTrash above: an emptying that took
	// nothing is still an answer, and as a plain number it was left out of the page, so the window said not
	// one word about a pass it had asked for. Nothing happened and nothing was said are not the same thing.
	Emptied *int   `json:"emptied,omitempty"`
	Freed   uint64 `json:"freed,omitempty"` // "empty": how much they were holding
	// "trash" and "empty": how many things this pass could not read or could not remove. They are left out
	// of the list or left where they are, and Detail carries the box's own words for the first of them. A
	// pass that goes quiet about what it skipped is a trash that fills up with him none the wiser.
	Stuck int `json:"stuck,omitempty"`
	// "trash": the trash folder itself can be read by other accounts on this box. It is made private when it
	// is made, and that can fail, and a trash of his that anybody can read is not a thing to find out later.
	OpenToOthers bool `json:"openToOthers,omitempty"`
}

type fileRow struct {
	Name  string `json:"name"`
	Kind  string `json:"kind"` // file, folder, link, pipe, device, socket, unknown
	Size  uint64 `json:"size"`
	Mode  uint32 `json:"mode"`
	MTime uint32 `json:"mtime"`
	// Who owns it: the name when the box said one in words, and the number it always carries. A window shows
	// the name and falls back to the number, which is what a person sees on a box whose accounts it cannot
	// name. Both are left out of the line when the box said neither, rather than being sent as a false zero.
	Owner string `json:"owner,omitempty"`
	UID   uint32 `json:"uid,omitempty"`
	HasID bool   `json:"hasid,omitempty"`
}

type spaceShown struct {
	Total uint64 `json:"total"`
	Free  uint64 `json:"free"`
}

// How many rows go in one page. Small enough that the first rows reach the window at once, large enough that a
// folder of thousands does not become thousands of messages.
const rowsPerPage = 200

// How much of a file the viewer reads at most, and how much travels in one page. The cap is what a person
// reads: a config file, a log, a script. Past it the file is not read at all and the window says so.
// errEnoughRead stops a viewer's read once it holds as much as the viewer shows.
var errEnoughRead = errors.New("read as much as the viewer shows")

const (
	readCap   = 2 << 20 // 2 MiB
	readPiece = 128 << 10
)

// files is the engine's side of a tab's files: one channel, opened the first time anything is asked, and the
// asks running on it.
type files struct {
	o        *out
	l        *link.Link
	mu       sync.Mutex
	opening  sync.Mutex // held only while the file channel is being opened; f.mu is free throughout
	c        *sftp.Client
	failedAt time.Time // when the last try to open the channel failed
	failed   error     // and what it said, for asks inside the quiet time after it
	jobs     map[uint64]context.CancelFunc
	trashNo  uint64 // counts the things this engine has put in a trash, so two in one second differ
}

// nextTrash gives each thing put in a trash a number of its own within this engine.
func (f *files) nextTrash() uint64 {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.trashNo++
	return f.trashNo
}

// How long after a failed opening the same answer is given without asking the box again.
const quietAfterFail = 2 * time.Second

func newFiles(o *out, l *link.Link) *files {
	return &files{o: o, l: l, jobs: map[uint64]context.CancelFunc{}}
}

// client opens the file channel the first time it is wanted, and keeps it.
//
// A try that fails is not the end of it. The first ask can land in the moment before the link is really ready,
// and a box can be busy; treating one failure as final leaves the browser dead for as long as that tab lives,
// with nothing a person can do but close it. So the next ask tries again. What a failure does buy is a short
// quiet time, so a run of asks cannot turn one refusal into a storm of channel openings at a box.
func (f *files) client(ctx context.Context) (*sftp.Client, error) {
	if c, err, have := f.clientNow(); have {
		return c, err
	}
	// The opening itself is held by a lock of its own, and f.mu is free throughout it. Holding f.mu across
	// it meant that a box slow to say it has a file subsystem held every other ask as well, including the
	// ones that come in on the engine's frame loop: one more press in the pane then froze that tab's
	// terminal until the box answered, which against a box that never answers is for ever. A loaded box is
	// exactly when he needs the terminal.
	f.opening.Lock()
	defer f.opening.Unlock()
	if c, err, have := f.clientNow(); have {
		return c, err
	}
	ch, err := f.l.OpenFiles(ctx)
	if err != nil {
		f.mu.Lock()
		f.failedAt, f.failed = time.Now(), err
		f.mu.Unlock()
		return nil, err
	}
	c, err := sftp.Start(ctx, ch)
	if err != nil {
		_ = ch.Close()
		f.mu.Lock()
		f.failedAt, f.failed = time.Now(), err
		f.mu.Unlock()
		return nil, err
	}
	f.mu.Lock()
	f.c = c
	f.failedAt, f.failed = time.Time{}, nil
	f.mu.Unlock()
	return c, nil
}

// clientNow answers from what is already known, without opening anything: the client if there is one, the
// last failure while its quiet time lasts, and whether either of those is an answer at all.
func (f *files) clientNow() (*sftp.Client, error, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.c != nil {
		return f.c, nil, true
	}
	if !f.failedAt.IsZero() && time.Since(f.failedAt) < quietAfterFail {
		return nil, f.failed, true
	}
	return nil, nil, false
}

// ask runs one thing main asked for, and sends back pages until it is done. It runs on its own goroutine, so
// one slow listing never holds up the next ask or anything else the engine is doing.
func (f *files) ask(a fileAsk) {
	if a.Do == "cancel" {
		f.mu.Lock()
		if stop, there := f.jobs[a.ID]; there {
			stop()
		}
		f.mu.Unlock()
		return
	}
	ctx, stop := context.WithCancel(context.Background())
	f.mu.Lock()
	// An id already running is not started again: main numbers them, and a repeat is a mistake somewhere.
	if _, there := f.jobs[a.ID]; there {
		f.mu.Unlock()
		stop()
		return
	}
	f.jobs[a.ID] = stop
	f.mu.Unlock()

	go func() {
		defer func() {
			f.mu.Lock()
			delete(f.jobs, a.ID)
			f.mu.Unlock()
			stop()
		}()
		if err := f.run(ctx, a); err != nil {
			if ctx.Err() != nil {
				f.page(filePage{ID: a.ID, Done: true}) // given up: said as finished, not as a failure
				return
			}
			f.page(filePage{ID: a.ID, Done: true, Error: say(err), Detail: detailOf(err)})
			return
		}
		f.page(filePage{ID: a.ID, Done: true})
	}()
}

func (f *files) run(ctx context.Context, a fileAsk) error {
	c, err := f.client(ctx)
	if err != nil {
		return err
	}
	switch a.Do {
	case "list":
		// Where the folder really is, as the box itself works it out: every row after this is under that name
		// and not under what was typed, so "." and ".." are already settled when the window shows it.
		where, err := c.Realpath(ctx, a.Path)
		if err != nil {
			return err
		}
		f.page(filePage{ID: a.ID, Where: where})
		buf := make([]fileRow, 0, rowsPerPage)
		if err := c.List(ctx, where, func(e []sftp.Entry) error {
			for _, x := range e {
				buf = append(buf, row(x.Name, x.Attrs, x.Owner))
				if len(buf) >= rowsPerPage {
					f.page(filePage{ID: a.ID, Rows: buf})
					buf = make([]fileRow, 0, rowsPerPage)
				}
			}
			return nil
		}); err != nil {
			return err
		}
		if len(buf) > 0 {
			f.page(filePage{ID: a.ID, Rows: buf})
		}
		// What is left of the disk, when the box says. A box that does not is not a fault: the window simply
		// has nothing to show there.
		if sp, err := c.Space(ctx, where); err == nil {
			f.page(filePage{ID: a.ID, Space: &spaceShown{Total: sp.Total, Free: sp.Free}})
		}
		return nil
	case "read":
		// A file read for the window to show. It is read-only and it is capped: a viewer exists to look at a
		// config file or a log, and reading a ten-gigabyte file into a window is not that. What is past the
		// cap is not read at all, and the window is told the file goes on.
		at, err := c.Stat(ctx, a.Path)
		if err != nil {
			return err
		}
		if !at.IsFile() {
			return errors.New("only a regular file can be read")
		}
		file, err := c.Open(ctx, a.Path)
		if err != nil {
			return err
		}
		defer func() {
			done, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			defer cancel()
			_ = file.Close(done)
		}()
		// Read the way a download reads, many blocks asked for at once (2026-12-21). It asked for one 32 KiB
		// block and waited for it, so 2 MiB at his 60 ms to a box was 64 round trips and four seconds of
		// "Reading it"; this is two. What is past the cap is still never asked for beyond the round that
		// crosses it, and never sent to the window.
		piece := make([]byte, 0, readPiece)
		var read uint64
		err = file.ReadInOrder(ctx, 0, func(p []byte, _ uint64) error {
			if left := readCap - read; uint64(len(p)) > left {
				p = p[:left]
			}
			read += uint64(len(p))
			piece = append(piece, p...)
			if len(piece) >= readPiece {
				f.pageData(a.ID, piece)
				piece = piece[:0]
			}
			if read >= readCap {
				return errEnoughRead
			}
			return nil
		})
		if err != nil && !errors.Is(err, errEnoughRead) && !errors.Is(err, io.EOF) {
			return err
		}
		if len(piece) > 0 {
			f.pageData(a.ID, piece)
		}
		if read >= readCap && at.Size > read {
			f.page(filePage{ID: a.ID, More: true})
		}
		return nil
	case "hash":
		// A box's own hash of one of its files, asked for because a person asked for it (plan B2.5, entry 3).
		// md5 is here only because people still paste md5 at each other; sha256 is what a transfer uses.
		which := link.SHA256
		if a.Name == "md5" {
			which = link.MD5
		} else if a.Name != "sha256" {
			return errors.New("only sha256 and md5 can be asked of a box")
		}
		sum, err := f.l.Hash(ctx, which, a.Path)
		if err != nil {
			return err
		}
		f.page(filePage{ID: a.ID, Hash: sum, Which: string(which)})
		return nil
	case "delete":
		if a.Forever {
			// Gone for good, which only happens where a trash is impossible and only after he has been asked
			// in those words. The guard is in here and not only in the window: a window that got this wrong
			// would erase files on a box that had a perfectly good trash.
			line, err := deleteForever(ctx, c, a.Path)
			if err != nil {
				return err
			}
			f.page(filePage{ID: a.ID, Trashed: &line, Forever: true})
			return nil
		}
		// Nothing is removed: it is moved into the trash on its own disk, and what it was is said back so the
		// window can show what the trash now holds (plan B4.4).
		line, err := f.toTrash(ctx, c, a.Path)
		if err != nil {
			return err
		}
		f.page(filePage{ID: a.ID, Trashed: &line})
		return nil
	case "cantrash":
		// Whether this folder's disk can hold a trash at all, asked before anything is deleted so the
		// question he is shown can say what pressing it will really do.
		_, err := trashOn(ctx, c, a.Path)
		if err != nil && !errors.Is(err, errNoTrash) {
			return err
		}
		none := errors.Is(err, errNoTrash)
		f.page(filePage{ID: a.ID, NoTrash: &none})
		return nil
	case "trash":
		bin, err := trashOn(ctx, c, a.Path)
		if err != nil {
			return err
		}
		lines, left, err := inTheTrash(ctx, c, bin)
		if err != nil {
			return err
		}
		// Asked of the folder each time it is opened rather than remembered from the moment it was made, so
		// a trash made before this app could say it, or opened up by something else since, still says it.
		open := false
		if at, err := c.Lstat(ctx, bin); err == nil && at.Mode&0o077 != 0 {
			open = true
		}
		f.page(filePage{ID: a.ID, Where: bin, Trash: lines, Stuck: left.n, Detail: left.why, OpenToOthers: open})
		return nil
	case "restore":
		bin, err := trashOn(ctx, c, a.Path)
		if err != nil {
			return err
		}
		line, err := f.fromTrash(ctx, c, bin, a.Name)
		if err != nil {
			return err
		}
		f.page(filePage{ID: a.ID, Trashed: &line})
		return nil
	case "empty":
		// Everything older than the days this trash keeps things. It runs on connecting and can be asked for
		// by hand; either way it only ever removes inside the trash folder itself.
		bin, err := trashOn(ctx, c, a.Path)
		if err != nil {
			return err
		}
		took, freed, left, err := emptyOld(ctx, c, bin, trashDays)
		if err != nil {
			return err
		}
		f.page(filePage{ID: a.ID, Emptied: &took, Freed: freed, Stuck: left.n, Detail: left.why})
		return nil
	case "get":
		return f.get(ctx, c, a)
	case "put":
		return f.put(ctx, c, a)
	case "rename":
		// A new name for one thing, in the folder it is already in. The name arrives on its own and the path
		// it goes to is worked out here, so nothing a view sends can move a thing into another folder.
		// Nothing is ever replaced: the name is looked at first, and the rename itself is the kind a box must
		// refuse when the name is taken, so the gap between the two cannot cost a file either.
		if err := boxName(a.Name); err != nil {
			return err
		}
		// The path is tidied first and has to be a whole path from the box's root. A folder named with a
		// slash on the end would otherwise have its parent read as itself, and the rename would make a folder
		// inside the very thing being renamed.
		from := path.Clean(a.Path)
		if !path.IsAbs(from) || from == "/" {
			return errNotAName
		}
		to := path.Join(path.Dir(from), a.Name)
		if to == from {
			return errNotAName
		}
		if _, err := c.Lstat(ctx, to); err == nil {
			return errAlreadyThere
		} else if !errors.Is(err, sftp.ErrNoSuchFile) {
			return err
		}
		if err := c.RenameNew(ctx, from, to); err != nil {
			return err
		}
		at, err := c.Lstat(ctx, to)
		if err != nil {
			return err
		}
		r := row(to, at, "")
		f.page(filePage{ID: a.ID, Attrs: &r})
		return nil
	case "folder":
		// One new folder inside the folder named. Its permissions are the box's own: the same as a person
		// typing mkdir there, because a folder Berth makes must be no different from one they made.
		if err := boxName(a.Name); err != nil {
			return err
		}
		made := path.Join(a.Path, a.Name)
		if _, err := c.Lstat(ctx, made); err == nil {
			return errAlreadyThere
		} else if !errors.Is(err, sftp.ErrNoSuchFile) {
			return err
		}
		if err := c.Mkdir(ctx, made); err != nil {
			return err
		}
		at, err := c.Lstat(ctx, made)
		if err != nil {
			return err
		}
		r := row(made, at, "")
		f.page(filePage{ID: a.ID, Attrs: &r})
		return nil
	case "stat":
		at, err := c.Stat(ctx, a.Path)
		if err != nil {
			return err
		}
		r := row(a.Path, at, "")
		f.page(filePage{ID: a.ID, Attrs: &r})
		return nil
	case "space":
		sp, err := c.Space(ctx, a.Path)
		if err != nil {
			return err
		}
		f.page(filePage{ID: a.ID, Space: &spaceShown{Total: sp.Total, Free: sp.Free}})
		return nil
	}
	return errors.New("the engine was asked something it does not do with files")
}

// boxName is what a thing on a box may be called when a person names it here: one plain name, and not a path.
// A slash would make it a step into another folder, and a control character would let a name lie in anything
// that is ever drawn or written as lines. The length is the one every box this app meets holds to.
func boxName(name string) error {
	if name == "" || len(name) > longestName || name == "." || name == ".." {
		return errNotAName
	}
	if strings.ContainsRune(name, '/') {
		return errNotAName
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			return errNotAName
		}
	}
	return nil
}

func row(name string, a sftp.Attrs, owner string) fileRow {
	return fileRow{Name: name, Kind: a.Kind(), Size: a.Size, Mode: a.Mode, MTime: a.MTime, Owner: owner, UID: a.UID, HasID: a.HasOwner()}
}

// detailOf is the real reason, for a person looking at a failure that says only "failed". It is cut to a
// line a window can hold and stripped of control characters: a box writes some of these, and a box's words
// are drawn as text and never acted on (plan B1).
func detailOf(err error) string {
	if err == nil {
		return ""
	}
	out := make([]rune, 0, 200)
	for _, r := range err.Error() {
		if r < 0x20 || r == 0x7f {
			r = ' '
		}
		out = append(out, r)
		if len(out) >= 200 {
			break
		}
	}
	return string(out)
}

// say turns a refusal into the words a window shows. A box's own words are never passed through as they are:
// they are a box's to choose, and the window draws its own rows.
func say(err error) string {
	switch {
	case errors.Is(err, sftp.ErrNoSuchFile):
		return "no-such-file"
	case errors.Is(err, sftp.ErrDenied):
		return "denied"
	case errors.Is(err, sftp.ErrTooMany):
		return "too-many"
	case errors.Is(err, sftp.ErrUnsupported):
		return "unsupported"
	case errors.Is(err, context.DeadlineExceeded):
		return "no-answer"
	case errors.Is(err, errNotAName):
		return "not-a-name"
	case errors.Is(err, errAlreadyThere):
		return "already-there"
	case errors.Is(err, errNotTheSame):
		return "not-the-same"
	case errors.Is(err, errNotAFolder):
		return "not-a-folder"
	case errors.Is(err, errInTheWay):
		return "in-the-way"
	case errors.Is(err, errNoRoomOnBox):
		return "box-full"
	case errors.Is(err, errBiggerThanSaid):
		return "bigger-than-said"
	case errors.Is(err, errNoTrash):
		return "no-trash"
	case errors.Is(err, errTrashIsPossible):
		return "trash-is-possible"
	case errors.Is(err, errRefused):
		return "refused"
	case errors.Is(err, os.ErrPermission):
		return "pc-denied"
	}
	if errors.Is(err, syscall.ENOSPC) {
		return "pc-full"
	}
	return "failed"
}

// pageData sends one piece of a file, base64 so it travels in the same JSON page everything else does.
func (f *files) pageData(id uint64, b []byte) {
	f.page(filePage{ID: id, Data: base64.StdEncoding.EncodeToString(b)})
}

func (f *files) page(p filePage) {
	body, err := json.Marshal(p)
	if err != nil {
		return
	}
	f.o.send(frame.TypeFilePage, body)
}

// close ends every ask and the channel with them.
func (f *files) close() {
	f.mu.Lock()
	for _, stop := range f.jobs {
		stop()
	}
	f.jobs = map[uint64]context.CancelFunc{}
	c := f.c
	f.c = nil
	f.mu.Unlock()
	if c != nil {
		done := make(chan struct{})
		go func() {
			_ = c.Close()
			close(done)
		}()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
		}
	}
}
