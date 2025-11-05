const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');
const { nanoid } = require('nanoid');

const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.static(path.join(__dirname, 'public')));

// Simple health
app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

// Endpoint to create a room id if the client wants a server-generated one
app.get('/api/create-room', (_req, res) => {
  const id = nanoid(8);
  res.json({ roomId: id });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// roomId => Set<WebSocket>
const rooms = new Map();

function getRoom(roomId) {
  if (!rooms.has(roomId)) rooms.set(roomId, new Set());
  return rooms.get(roomId);
}

function broadcastToRoom(roomId, sender, data) {
  const room = rooms.get(roomId);
  if (!room) return;
  for (const client of room) {
    if (client !== sender && client.readyState === client.OPEN) {
      client.send(data);
    }
  }
}

wss.on('connection', (ws) => {
  ws._roomId = null;
  ws._role = null; // 'sender' | 'receiver'

  ws.on('message', (message) => {
    let payload;
    try {
      payload = JSON.parse(message);
    } catch {
      return;
    }

    const { type } = payload || {};

    if (type === 'join') {
      const { roomId, role } = payload;
      if (!roomId || !role) {
        ws.send(JSON.stringify({ type: 'error', error: 'roomId and role required' }));
        return;
      }
      const room = getRoom(roomId);
      if (room.size >= 2 && !room.has(ws)) {
        ws.send(JSON.stringify({ type: 'full' }));
        return;
      }
      room.add(ws);
      ws._roomId = roomId;
      ws._role = role;
      ws.send(JSON.stringify({ type: 'joined', roomId }));
      // Notify others someone joined
      broadcastToRoom(roomId, ws, JSON.stringify({ type: 'peer-joined', role }));
      return;
    }

    if (!ws._roomId) {
      ws.send(JSON.stringify({ type: 'error', error: 'join a room first' }));
      return;
    }

    // Relay signaling messages within the room
    if (type === 'offer' || type === 'answer' || type === 'ice') {
      broadcastToRoom(ws._roomId, ws, JSON.stringify(payload));
      return;
    }

    if (type === 'leave') {
      const room = rooms.get(ws._roomId);
      if (room) {
        room.delete(ws);
        broadcastToRoom(ws._roomId, ws, JSON.stringify({ type: 'peer-left' }));
        if (room.size === 0) rooms.delete(ws._roomId);
      }
      ws._roomId = null;
      return;
    }
  });

  ws.on('close', () => {
    if (ws._roomId) {
      const room = rooms.get(ws._roomId);
      if (room) {
        room.delete(ws);
        broadcastToRoom(ws._roomId, ws, JSON.stringify({ type: 'peer-left' }));
        if (room.size === 0) rooms.delete(ws._roomId);
      }
    }
  });
});

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});


