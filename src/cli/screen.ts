// The terminal: one full-screen frame at a time, one key at a time.
import { emitKeypressEvents, type Interface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { fit, type Frame, type Style } from "./draw.js";

type Input = Readable & { setRawMode?(on: boolean): unknown };
type Output = Writable & { columns?: number; rows?: number; getColorDepth?(env?: object): number };

/** The person asked to leave, from any screen or in the middle of a download. */
export class Leave extends Error {}

export type KeyPress = { name: "up" | "down" | "left" | "right" | "enter" | "escape" | "backspace" | "clear" } | { name: "char"; char: string };

// The same physical keys while a Korean keyboard is on.
const HANGUL_KEYS: Record<string, string> = {
  ㅛ: "y", ㅜ: "n", ㅌ: "x", ㅂ: "q", ㅃ: "q", ㄱ: "r", ㄲ: "r", ㅣ: "l", ㅏ: "k", ㅁ: "a", ㄴ: "s", ㅕ: "u", ㅡ: "m",
};
export const letter = (char: string): string => HANGUL_KEYS[char] ?? char.toLowerCase();

export function detectStyle(output: Output, env: NodeJS.ProcessEnv = process.env, platform = process.platform): Style {
  const columns = output.columns || 80;
  const depth = env["NO_COLOR"] ? 1 : (output.getColorDepth?.(env) ?? 1);
  const locale = env["LC_ALL"] || env["LC_CTYPE"] || env["LANG"] || "";
  const ascii =
    env["TERM"] === "linux" ||
    env["TERM"] === "dumb" ||
    (platform === "win32" ? !env["WT_SESSION"] && !env["TERM_PROGRAM"] && !env["TERM"] : locale !== "" && !/utf-?8/i.test(locale));
  return {
    // One column short of the edge, where some terminals wrap.
    width: Math.max(24, Math.min(64, columns - 1)),
    rows: output.rows || 24,
    colors: depth >= 8 ? 256 : depth >= 4 ? 16 : 0,
    ascii,
  };
}

export class Screen {
  private queue: KeyPress[] = [];
  private waiting: { resolve(k: KeyPress): void; reject(e: Error): void } | null = null;
  private busyReject: ((e: Error) => void) | null = null;
  private left = false;
  private last: ((s: Style) => Frame) | null = null;
  private readonly plain: boolean;

  constructor(
    private readonly input: Input,
    private readonly output: Output,
    private readonly env: NodeJS.ProcessEnv = process.env
  ) {
    // No cursor control: print each frame under the last one.
    this.plain = env["TERM"] === "dumb";
    // Esc on its own is reported after 50 ms instead of half a second.
    emitKeypressEvents(input, { escapeCodeTimeout: 50 } as unknown as Interface);
    input.setRawMode?.(true);
    input.on("keypress", this.onKeypress);
    input.on("end", this.onEnd);
    output.on("resize", this.redraw);
    input.resume();
    if (!this.plain) output.write("\x1b[?1049h\x1b[?25l");
  }

  close(): void {
    this.input.off("keypress", this.onKeypress);
    this.input.off("end", this.onEnd);
    this.output.off("resize", this.redraw);
    this.input.setRawMode?.(false);
    this.input.pause();
    this.output.write(this.plain ? "\n" : "\x1b[0m\x1b[?25h\x1b[?1049l");
  }

  draw(frame: (s: Style) => Frame): void {
    this.last = frame;
    this.redraw();
  }

  private redraw = (): void => {
    if (!this.last) return;
    const style = detectStyle(this.output, this.env);
    const { lines, cursor } = fit(this.last(style), style.rows);
    const text = style.ascii ? lines.map((l) => l.replaceAll("…", "~")) : lines;
    if (this.plain) {
      this.output.write("\n" + text.join("\n") + "\n");
      return;
    }
    const place = cursor ? `\x1b[${cursor.row + 1};${cursor.col + 1}H\x1b[?25h` : "\x1b[?25l";
    this.output.write("\x1b[H" + text.map((l) => l + "\x1b[K").join("\r\n") + "\x1b[J" + place);
  };

  /** Forget keys pressed before now, so a held or doubled key cannot answer the next question. */
  flush(): void {
    this.queue = [];
  }

  key(): Promise<KeyPress> {
    if (this.left) return Promise.reject(new Leave());
    const next = this.queue.shift();
    if (next) return Promise.resolve(next);
    return new Promise((resolve, reject) => (this.waiting = { resolve, reject }));
  }

  /** Wait for work while Esc and Ctrl-C still leave. Other keys are ignored. */
  async busy<T>(work: Promise<T>): Promise<T> {
    if (this.left) throw new Leave();
    try {
      return await Promise.race([work, new Promise<never>((_, reject) => (this.busyReject = reject))]);
    } finally {
      this.busyReject = null;
      this.flush();
    }
  }

  private leave(): void {
    this.left = true;
    this.busyReject?.(new Leave());
    this.waiting?.reject(new Leave());
    this.waiting = null;
  }

  private onEnd = (): void => this.leave();

  private onKeypress = (str: string | undefined, k: { name?: string; ctrl?: boolean; meta?: boolean; sequence?: string }): void => {
    if (k.ctrl && (k.name === "c" || k.name === "d")) return this.leave();
    const press = toKey(str, k);
    if (!press) return;
    if (this.busyReject) {
      if (press.name === "escape") this.leave();
      return;
    }
    if (this.waiting) {
      const { resolve } = this.waiting;
      this.waiting = null;
      resolve(press);
    } else {
      this.queue.push(press);
    }
  };
}

function toKey(str: string | undefined, k: { name?: string; ctrl?: boolean; meta?: boolean }): KeyPress | null {
  switch (k.name) {
    case "up":
    case "down":
    case "left":
    case "right":
    case "escape":
    case "backspace":
      return { name: k.name };
    case "tab":
      return { name: "right" };
    case "return":
    case "enter":
      return { name: "enter" };
  }
  if (k.ctrl) return k.name === "u" ? { name: "clear" } : null;
  if (k.meta || !str || /\p{Cc}/u.test(str)) return null;
  return { name: "char", char: str };
}
