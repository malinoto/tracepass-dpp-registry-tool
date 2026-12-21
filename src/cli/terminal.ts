/** Asks and tells the person at the keyboard. */
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";

/** The person, as the commands see them. */
export interface Terminal {
  /** False for a scheduled run: nobody can answer. */
  readonly isInteractive: boolean;
  say(line: string): void;
  ask(question: string): Promise<string>;
  /** Like `ask`, without showing what is typed. */
  askSecret(question: string): Promise<string>;
}

async function question(text: string, isSecret: boolean): Promise<string> {
  let isMuted = false;
  const output = new Writable({
    write(chunk: Buffer, _encoding, done) {
      if (!isMuted) process.stdout.write(chunk);
      done();
    },
  });
  const reader = createInterface({ input: process.stdin, output, terminal: true });
  try {
    const answer = reader.question(`${text} `);
    isMuted = isSecret;
    return (await answer).trim();
  } finally {
    reader.close();
    if (isSecret) process.stdout.write("\n");
  }
}

/** The real terminal. */
export const terminal: Terminal = {
  isInteractive: process.stdin.isTTY && process.stdout.isTTY,
  /**
   * Write one line.
   * @param line the line
   */
  say(line) {
    process.stdout.write(`${line}\n`);
  },
  /**
   * Ask a question.
   * @param text the question
   * @returns the answer
   */
  ask(text) {
    return question(text, false);
  },
  /**
   * Ask for a secret.
   * @param text the question
   * @returns the answer
   */
  askSecret(text) {
    return question(text, true);
  },
};
