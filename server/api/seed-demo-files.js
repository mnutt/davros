const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const apiWs = require('../api-ws');

module.exports = function seedDemoFiles(root, samples) {
  let seeding = false;
  return async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    if (seeding) return res.status(409).json({ error: 'Demo files are already being seeded.' });
    seeding = true;
    let copied = false;
    try {
      if ((await fs.readdir(root)).length !== 0) {
        return res.status(409).json({ error: 'Demo files require an empty root directory.' });
      }
      // Bundled samples are flat files. Exclusive copies preserve uploads,
      // including when another request creates a file during seeding.
      for (const entry of await fs.readdir(samples, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        try {
          await fs.copyFile(
            path.join(samples, entry.name),
            path.join(root, entry.name),
            constants.COPYFILE_EXCL,
          );
          copied = true;
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
        }
      }
      res.status(204).end();
    } catch {
      res.status(500).json({ error: 'Could not seed demo files. Please try again.' });
    } finally {
      seeding = false;
      // Also refresh clients after a partially successful copy.
      if (copied) apiWs.notify('/');
    }
  };
};
