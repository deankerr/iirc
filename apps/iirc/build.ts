/**
 * Compiles `iirc` into one executable.
 *
 * ```sh
 * bun apps/iirc/build.ts                          # dist/iirc
 * bun apps/iirc/build.ts --outfile /tmp/iirc      # anywhere else
 * ```
 *
 * @packageDocumentation
 */
import { rmSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const repository = path.join(import.meta.dir, "..", "..");

const { values } = parseArgs({ options: { outfile: { type: "string" } }, strict: true });

const outfile = path.resolve(values.outfile ?? path.join(repository, "dist", "iirc"));

const built = await Bun.build({
  compile: {
    // What it does comes from its arguments and its data directory alone, never from a
    // `.env`, `bunfig.toml`, `package.json`, or `tsconfig.json` where it happens to start.
    autoloadBunfig: false,
    autoloadDotenv: false,
    autoloadPackageJson: false,
    autoloadTsconfig: false,
    outfile,
  },
  entrypoints: [path.join(import.meta.dir, "src", "main.ts")],
  // The executable carries its own source map, compressed, so a stack trace in the log names
  // the source. The copy Bun also writes beside it is not needed.
  sourcemap: "linked",
});

rmSync(`${outfile}.map`, { force: true });

if (!built.success) {
  process.stderr.write(`${built.logs.map((log) => log.message).join("\n")}\n`);
  process.exit(1);
}

process.stdout.write(`${outfile}\n`);
