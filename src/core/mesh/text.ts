/** Reading numbers and words straight from the bytes of text files (ASCII STL, OBJ, ASCII PLY), without strings. */

const isSpace = (c: number) => c === 32 || c === 9 || c === 13 || c === 10 || c === 12 || c === 11;

/** Moves through whitespace-separated words of `bytes[pos, end)`. */
export class Words {
  /** the current word is bytes[start, end) */
  start = 0;
  end = 0;

  constructor(
    readonly bytes: Uint8Array,
    public pos = 0,
    readonly limit = bytes.length,
  ) {}

  /** Advances to the next word; false at the end. Stops at line ends when `inLine` (for OBJ). */
  next(inLine = false): boolean {
    const b = this.bytes;
    let i = this.pos;
    while (i < this.limit && isSpace(b[i])) {
      if (inLine && b[i] === 10) {
        this.pos = i;
        return false;
      }
      i++;
    }
    if (i >= this.limit) {
      this.pos = i;
      return false;
    }
    this.start = i;
    while (i < this.limit && !isSpace(b[i])) i++;
    this.end = i;
    this.pos = i;
    return true;
  }

  /** The current word equals `word` (ASCII). */
  is(word: string): boolean {
    if (this.end - this.start !== word.length) return false;
    for (let k = 0; k < word.length; k++) if (this.bytes[this.start + k] !== word.charCodeAt(k)) return false;
    return true;
  }

  number(): number {
    return parseNumber(this.bytes, this.start, this.end);
  }

  /** The current word as text (UTF-8). */
  text(): string {
    return decodeUtf8(this.bytes, this.start, this.end);
  }

  /** The rest of the current line, trimmed, as text; moves to the line end. */
  restOfLine(): string {
    const b = this.bytes;
    let i = this.pos;
    while (i < this.limit && b[i] !== 10) i++;
    const s = decodeUtf8(b, this.pos, i).trim();
    this.pos = i;
    return s;
  }

  /** Skips to the start of the next line. */
  skipLine(): void {
    const b = this.bytes;
    let i = this.pos;
    while (i < this.limit && b[i] !== 10) i++;
    this.pos = Math.min(this.limit, i + 1);
  }
}

const decoder = new TextDecoder();

export function decodeUtf8(bytes: Uint8Array, start: number, end: number): string {
  return decoder.decode(bytes.subarray(start, end));
}

/** The number written in bytes[start, end) (ASCII); NaN when it is not one. */
export function parseNumber(b: Uint8Array, start: number, end: number): number {
  let i = start;
  let neg = false;
  if (b[i] === 45) {
    neg = true;
    i++;
  } else if (b[i] === 43) i++;
  let value = 0;
  let digits = 0;
  while (i < end && b[i] >= 48 && b[i] <= 57) {
    value = value * 10 + (b[i] - 48);
    i++;
    digits++;
  }
  if (i < end && b[i] === 46) {
    i++;
    let scale = 1;
    let frac = 0;
    while (i < end && b[i] >= 48 && b[i] <= 57) {
      if (scale < 1e15) {
        frac = frac * 10 + (b[i] - 48);
        scale *= 10;
      }
      i++;
      digits++;
    }
    value += frac / scale;
  }
  if (digits && i < end && (b[i] === 101 || b[i] === 69)) {
    i++;
    let eneg = false;
    if (b[i] === 45) {
      eneg = true;
      i++;
    } else if (b[i] === 43) i++;
    let exp = 0;
    let edigits = 0;
    while (i < end && b[i] >= 48 && b[i] <= 57) {
      exp = exp * 10 + (b[i] - 48);
      i++;
      edigits++;
    }
    if (!edigits) return NaN;
    value *= 10 ** (eneg ? -exp : exp);
  }
  if (!digits || i !== end) {
    // nan, inf, 1.#QNAN and other spellings
    const n = Number(decodeUtf8(b, start, end));
    return Number.isNaN(n) ? NaN : n;
  }
  return neg ? -value : value;
}

/** The integer written in bytes[start, end), stopping at the first non-digit (OBJ "12/7/3"); NaN without digits. */
export function parseIntAt(b: Uint8Array, start: number, end: number): { value: number; end: number } {
  let i = start;
  let neg = false;
  if (b[i] === 45) {
    neg = true;
    i++;
  } else if (b[i] === 43) i++;
  let value = 0;
  const first = i;
  while (i < end && b[i] >= 48 && b[i] <= 57) {
    value = value * 10 + (b[i] - 48);
    i++;
  }
  return { value: i === first ? NaN : neg ? -value : value, end: i };
}
