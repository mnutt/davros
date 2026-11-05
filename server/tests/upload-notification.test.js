const { once } = require('node:events');
const fs = require('node:fs/promises');
const request = require('supertest');
const WebSocket = require('ws');
const support = require('./support');

describe('cross-tab upload notifications', () => {
  it('notifies a connected root viewer after another client uploads', async () => {
    const server = support.makeApp();
    const root = process.env.STORAGE_PATH;
    const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws-files`);
    try {
      await once(socket, 'open');
      const message = once(socket, 'message');
      await request(server)
        .put('/dav/uploaded.txt')
        .type('text/plain')
        .send('Uploaded from another tab')
        .expect(201);
      const [data] = await message;
      expect(JSON.parse(data.toString())).toEqual({ file: '' });
      await request(server)
        .propfind('/dav/')
        .expect((response) => {
          expect(support.directoryListing(response).map((entry) => entry.href)).toContain(
            '/dav/uploaded.txt',
          );
        });
    } finally {
      const closed = once(socket, 'close');
      socket.close();
      await closed;
      await support.closeServer(server);
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
