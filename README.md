# P2P Share

Peer‑to‑peer file sharing like ToffeeShare. Uses WebRTC data channels for direct file transfer; a lightweight WebSocket server only relays signaling (no file storage).

## Features
- Send multiple files peer‑to‑peer
- Progress indicator
- Room code + shareable URL + QR code
- No file storage on the server

## Run locally (Windows PowerShell)
```powershell
# From the project folder
npm install
npm start
# Open http://localhost:3000
```

## How it works
- Express serves the static frontend in `public/`.
- WebSocket signaling (in `server.js`) relays SDP offers/answers and ICE candidates in a room with up to 2 peers.
- Files are sent over a WebRTC RTCDataChannel with chunking and basic flow control.

## Notes
- Large files depend on your network and browser limits. Keep the tab active during transfer.
- Because it’s peer‑to‑peer, both devices must be online and able to negotiate WebRTC (STUN is used).

## Project structure
- `server.js` – Express + WebSocket signaling server
- `public/index.html` – UI
- `public/app.js` – WebRTC logic (send/receive)
- `public/style.css` – styles

