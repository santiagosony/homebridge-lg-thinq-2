import * as readline from 'node:readline';
import { Writable } from 'node:stream';

type PromptStreams = {
  input?: NodeJS.ReadableStream & { isTTY?: boolean };
  output?: NodeJS.WritableStream;
};

/** Asks a question and returns the answer, shown as it is typed. */
export function ask(question: string, streams: PromptStreams = {}): Promise<string> {
  const { input = process.stdin, output = process.stdout } = streams;
  const rl = readline.createInterface({ input, output });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

/**
 * Asks for a secret, such as a password, without showing what is typed.
 *
 * readline echoes the typed text through its output stream; that stream writes the
 * question and then nothing until the answer is complete.
 */
export function askHidden(question: string, streams: PromptStreams = {}): Promise<string> {
  const { input = process.stdin, output = process.stdout } = streams;
  let muted = false;
  const mutedOutput = new Writable({
    write(chunk, encoding, callback) {
      if (!muted) {
        output.write(chunk, encoding);
      }
      callback();
    },
  });
  const rl = readline.createInterface({ input, output: mutedOutput, terminal: Boolean(input.isTTY) });

  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      output.write('\n');
      resolve(answer);
    });
    // The question is written by now; hide what follows.
    muted = true;
  });
}
