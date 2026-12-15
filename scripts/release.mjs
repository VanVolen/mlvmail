#!/usr/bin/env node
// Publishes a new MLV Mail version:
//   npm run release -- 1.2.0
// Sets the version in package.json, tauri.conf.json, Cargo.toml and
// Cargo.lock, commits, tags v1.2.0 and pushes. GitHub Actions then builds,
// signs and publishes the release; installed apps pick it up automatically.
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const version = process.argv[2]?.replace(/^v/, "");
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error("Usage: npm run release -- <major.minor.patch>   (e.g. npm run release -- 1.2.0)");
  process.exit(1);
}

const sh = (cmd) => execSync(cmd, { stdio: ["ignore", "pipe", "inherit"] }).toString().trim();

if (sh("git status --porcelain")) {
  console.error("You have uncommitted changes. Commit them first (git add -A && git commit -m \"...\"), then run the release again.");
  process.exit(1);
}

const current = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).version;
const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};
if (!newer(version, current)) {
  console.error(`Version ${version} must be higher than the current version ${current}; installed apps only update to newer versions.`);
  process.exit(1);
}
if (sh(`git tag --list v${version}`)) {
  console.error(`Tag v${version} already exists.`);
  process.exit(1);
}

const edit = (file, fn) => writeFileSync(file, fn(readFileSync(file, "utf8")));
edit("package.json", (s) => s.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`));
edit("src-tauri/tauri.conf.json", (s) => s.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`));
edit("src-tauri/Cargo.toml", (s) => s.replace(/^version = "[^"]+"/m, `version = "${version}"`));
edit("src-tauri/Cargo.lock", (s) => s.replace(/(name = "mlv-mail"\r?\nversion = ")[^"]+(")/, `$1${version}$2`));
try {
  edit("package-lock.json", (s) => {
    const j = JSON.parse(s);
    j.version = version;
    if (j.packages?.[""]) j.packages[""].version = version;
    return JSON.stringify(j, null, 2) + "\n";
  });
} catch {
  /* no lockfile */
}

execSync("git add package.json package-lock.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock", { stdio: "inherit" });
execSync(`git commit -m "Release v${version}"`, { stdio: "inherit" });
execSync(`git tag -a v${version} -m "MLV Mail v${version}"`, { stdio: "inherit" });
execSync("git push", { stdio: "inherit" });
execSync(`git push origin v${version}`, { stdio: "inherit" });

console.log(`\nv${version} pushed. Follow the build at https://github.com/VanVolen/mlvmail/actions`);
console.log("When it finishes (about 15 minutes), installed apps offer the update.");
