// Whether the box coloured the prompt itself.
//
// Berth paints a prompt's row in the box's own colour, because that is what tells a prompt from the output
// under it. That paint covers every cell of the row, so a prompt the box already coloured, which is what a
// `PS1` with colours in it sends, came out flat in one colour: his own colour did nothing and looked like a
// setting the app ignored. His decision of 2026-11-21 is that the prompt's colour comes from the box and not
// from Berth, so the row is read first and Berth paints only where the box left it plain.
//
// It is a function of its own, with no terminal in it, because the only other way to prove it is to look at a
// coloured prompt on a screen with a graphics renderer, and the one this app is tested on has none.

export interface PromptCell {
  getChars(): string;
  isFgDefault(): boolean;
}

export interface PromptLine {
  getCell(i: number): PromptCell | undefined;
}

export const boxColouredPrompt = (line: PromptLine | undefined, upTo: number): boolean => {
  if (!line) return false;
  for (let i = 0; i < upTo; i++) {
    const cell = line.getCell(i);
    // A blank cell says nothing about colour: a space carries whatever colour was last set, and a prompt that
    // ends in one would otherwise count as coloured on every box in the world.
    if (!cell || cell.getChars().trim() === '') continue;
    if (!cell.isFgDefault()) return true;
  }
  return false;
};
