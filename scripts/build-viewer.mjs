// Builds `viewer-src/viewer.ts` into `viewer/`, which is committed: people install the plugin without a build. Run it
// after a change there or of `@pierre/diffs` (`npm run viewer`); `npm test` checks that it is up to date.
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The languages colored, by Shiki's ids: others show plain. Every one is a file of its own, loaded when used. */
const LANGUAGES =
	"angular-html astro bash bat c clojure cmake cpp csharp css csv dart diff docker elixir elm erlang fish fsharp gleam glsl go graphql groovy haskell haml handlebars hcl html html-derivative http ini java javascript jinja json json5 jsonc jsonl jsx julia kotlin latex less liquid log lua make markdown matlab mdx nginx nim nix objective-c ocaml pascal perl php postcss powershell prisma proto pug puppet python r razor regex ruby rust sass scala scheme scss shellscript solidity sql stylus svelte swift systemverilog tcl terraform tex toml ts-tags tsx twig typescript vb verilog vhdl viml vue wasm wgsl xml yaml zig".split(
		" ",
	);

/** Changes one file of a dependency; fails when the text it changes is gone, so an update can't drop it silently. */
function patched(filter, changes) {
	return {
		name: `patch ${filter}`,
		setup: ({ onLoad }) =>
			onLoad({ filter }, async ({ path }) => {
				let contents = await readFile(path, "utf8");
				for (const [from, to] of changes) {
					if (!contents.includes(from)) throw new Error(`${basename(path)} no longer has: ${from}`);
					contents = contents.replaceAll(from, to);
				}
				return { contents, loader: "js" };
			}),
	};
}

export async function buildViewer() {
	const result = await build({
		absWorkingDir: ROOT,
		entryPoints: { viewer: "viewer-src/viewer.ts" },
		outdir: "viewer",
		bundle: true,
		splitting: true,
		format: "esm",
		target: "es2023",
		minify: true,
		legalComments: "none",
		entryNames: "[name]",
		chunkNames: "[name]-[hash]",
		define: { "process.env.NODE_ENV": '"production"' },
		write: false,
		logLevel: "error",
		plugins: [
			// Markup without `style` attributes and elements: the page's CSP refuses both (`styled` in `viewer.ts`).
			patched(/diffs\/dist\/utils\/hastToHtml\.js$/, [
				['style: "style"', 'style: "data-s"'],
				['attribute = `style="', 'attribute = `data-s="'],
			]),
			patched(/diffs\/dist\/utils\/(hostTheme|createUnsafeCSSStyleNode)\.js$/, [
				['document.createElement("style")', 'Object.assign(document.createElement("kb-style"), { hidden: true })'],
			]),
			{
				name: "fewer languages",
				setup: ({ onLoad }) =>
					onLoad(
						{ filter: /shiki\/dist\/langs-bundle-full[^/]*\.mjs$|shiki\/dist\/langs\.mjs$/ },
						async ({ path }) => {
							const text = await readFile(path, "utf8");
							if (!text.includes("import(")) return undefined;
							const wanted = new Set(LANGUAGES);
							// Each entry is `{ "id": "x", …, "import": (() => import("@shikijs/langs/x")) }`.
							const contents = text.replace(
								/import\((["'])@shikijs\/langs\/([^"']+)\1\)/g,
								(whole, _quote, id) => (wanted.has(id) ? whole : "Promise.resolve({ default: [] })"),
							);
							return { contents, loader: "js", resolveDir: dirname(path) };
						},
					),
			},
		],
	});
	return result.outputFiles.map(({ path, contents }) => ({ name: basename(path), contents }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const files = await buildViewer();
	const folder = join(ROOT, "viewer");
	await rm(folder, { recursive: true, force: true });
	await mkdir(folder, { recursive: true });
	for (const { name, contents } of files) await writeFile(join(folder, name), contents);
	const hash = createHash("sha256");
	for (const { name, contents } of files.toSorted((a, b) => (a.name < b.name ? -1 : 1)))
		hash.update(name).update(contents);
	// What the page asks for: a new build is a new address, so browsers may keep every file for good.
	await writeFile(
		join(ROOT, "viewer-version.ts"),
		`/** The build in \`viewer/\` (\`npm run viewer\` writes it). */\nexport const VIEWER_VERSION = "${hash.digest("hex").slice(0, 16)}";\n`,
	);
	const size = files.reduce((sum, { contents }) => sum + contents.length, 0);
	console.log(`${files.length} files, ${(size / 1e6).toFixed(1)} MB`);
}
