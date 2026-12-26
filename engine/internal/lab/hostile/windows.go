package hostile

import (
	"crypto/md5"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf16"
)

// The one form the app sends PowerShell a command in that runs once and ends.
const powerShellOnce = "powershell -NoProfile -NonInteractive -EncodedCommand "

var fileHashAsked = regexp.MustCompile(`Get-FileHash -Algorithm (SHA256|MD5) -LiteralPath '((?:[^']|'')*)'`)

// DecodePowerShell undoes -EncodedCommand: base64 of UTF-16 little-endian. Empty when it is not that.
func DecodePowerShell(encoded string) string {
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(raw)%2 != 0 {
		return ""
	}
	units := make([]uint16, len(raw)/2)
	for i := range units {
		units[i] = uint16(raw[2*i]) | uint16(raw[2*i+1])<<8
	}
	return string(utf16.Decode(units))
}

// hashOnWindows answers a hash asked through PowerShell the way a Windows box does: the real hash of the real
// file, lower case, then the two spaces and dash the app asks it to print. The path is read back out of the
// script exactly as PowerShell reads its single quotes, and taken as under the box's files.
func hashOnWindows(cmd, files string) string {
	m := fileHashAsked.FindStringSubmatch(DecodePowerShell(strings.TrimPrefix(cmd, powerShellOnce)))
	if m == nil {
		return ""
	}
	if files == "" {
		return "powershell : The term 'powershell' is not recognized\n"
	}
	path := strings.ReplaceAll(strings.ReplaceAll(m[2], "''", "'"), `\`, "/")
	whole := filepath.Join(files, filepath.FromSlash(path))
	if strings.HasPrefix(path, files+"/") {
		whole = filepath.FromSlash(path)
	}
	b, err := os.ReadFile(whole)
	if err != nil {
		return "Get-FileHash : Cannot find path because it does not exist.\n"
	}
	if m[1] == "MD5" {
		sum := md5.Sum(b)
		return strings.ToLower(hex.EncodeToString(sum[:])) + "  -\r\n"
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:]) + "  -\r\n"
}
