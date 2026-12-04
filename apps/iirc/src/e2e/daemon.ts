/**
 * What the end-to-end runs share: running `iirc`, from source or compiled, and starting its
 * Daemon on a port the kernel picks.
 *
 * @packageDocumentation
 */
/**
 * Runs `iirc` to its end.
 * @param command - How to run it, such as `["bun", "src/main.ts"]` or a compiled executable.
 * @param args - Its arguments.
 * @returns Its exit code, stdout, and stderr.
 */
export const run = async (command: readonly string[], ...args: readonly string[]) => {
  const child = Bun.spawn([...command, ...args], { stderr: "pipe", stdout: "pipe" });

  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);

  return { code, stderr, stdout };
};

/**
 * Starts `iirc daemon` on a port the kernel picks, and waits until it listens.
 * @param command - How to run `iirc`.
 * @param dataDir - Its data directory.
 * @param args - More arguments.
 * @returns Where it listens, and the process.
 */
export const startDaemon = async (
  command: readonly string[],
  dataDir: string,
  ...args: readonly string[]
) => {
  const child = Bun.spawn(
    [...command, "daemon", "--data-dir", dataDir, "--listen", "127.0.0.1:0", ...args],
    { stderr: "pipe", stdout: "inherit" }
  );

  const reader = child.stderr.getReader();
  const decoder = new TextDecoder();
  let logged = "";

  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- reading the log in order
    const chunk = await reader.read();

    if (chunk.done) {
      throw new Error(`the daemon ended before listening: ${logged}`);
    }

    logged += decoder.decode(chunk.value);
    const port = /Listening on http:\/\/127\.0\.0\.1:(?<port>\d+)/u.exec(logged)?.groups?.port;

    if (port !== undefined) {
      reader.releaseLock();

      return { base: `http://127.0.0.1:${port}`, child };
    }
  }
};
