// Node is only needed during npm installation.
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const { version } = require("./package.json");
const name = `doket-${process.platform}-${process.arch}`;
const target = `${__dirname}/bin/doket`;

function install() {
  let source;

  try {
    source = require.resolve(`${name}/bin/doket`);
  } catch {
    throw new Error(
      `Missing ${name}@${version}. Reinstall with --include=optional.`,
    );
  }

  if (require(`${name}/package.json`).version !== version) {
    throw new Error(
      `Expected ${name}@${version}. Reinstall with --include=optional.`,
    );
  }

  // Keep the placeholder or previous binary until the replacement passes verification.
  const stage = fs.mkdtempSync(`${target}-`);
  const file = `${stage}/doket`;

  try {
    try {
      fs.accessSync(source, fs.constants.X_OK);
      fs.linkSync(source, file);
    } catch {
      // Copy across filesystems or to restore execute bits without changing a shared inode.
      fs.copyFileSync(source, file);
      fs.chmodSync(file, 0o755);
    }

    const result = spawnSync(file, ["--version"], {
      encoding: "utf8",
      timeout: 15_000,
    });

    if (result.status !== 0 || result.stdout.trim() !== `doket v${version}`) {
      throw new Error(
        `${name} failed verification. Expected doket v${version}.`,
      );
    }

    fs.renameSync(file, target);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

try {
  install();
} catch (error) {
  console.error(`doket: ${error.message}`);
  process.exitCode = 1;
}
