import { describe, expect, test } from '@jest/globals';
import { PassThrough } from 'node:stream';
import { ask, askHidden } from './cliPrompt.js';

function streams(options: { tty?: boolean } = {}) {
  const input = new PassThrough() as PassThrough & { isTTY?: boolean };
  input.isTTY = options.tty;
  const output = new PassThrough();
  let written = '';
  output.on('data', chunk => {
    written += chunk.toString();
  });
  return { input, output, written: () => written };
}

describe('CLI prompts', () => {
  test('ask returns the typed answer', async () => {
    const { input, output, written } = streams();
    const answer = ask('Username: ', { input, output });
    input.write('test@example.com\n');

    await expect(answer).resolves.toBe('test@example.com');
    expect(written()).toContain('Username: ');
  });

  test.each([
    ['a terminal', true],
    ['piped input', false],
  ])('askHidden does not show the typed password, with %s', async (_name, tty) => {
    const { input, output, written } = streams({ tty });
    const answer = askHidden('LG password: ', { input, output });
    input.write('made-up-password\r\n');

    await expect(answer).resolves.toBe('made-up-password');
    expect(written()).toContain('LG password: ');
    expect(written()).not.toContain('made-up-password');
    expect(written()).not.toContain('*');
  });
});
