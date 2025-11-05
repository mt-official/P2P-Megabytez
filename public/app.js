(() => {
  const fileInput = document.getElementById('fileInput');
  const createLinkBtn = document.getElementById('createLinkBtn');
  const shareSection = document.getElementById('shareSection');
  const roomCodeEl = document.getElementById('roomCode');
  const shareLinkEl = document.getElementById('shareLink');
  const copyBtn = document.getElementById('copyBtn');
  const sendProgress = document.getElementById('sendProgress');
  const sendProgressBar = document.getElementById('sendProgressBar');
  const sendStatus = document.getElementById('sendStatus');

  const roomInput = document.getElementById('roomInput');
  const joinBtn = document.getElementById('joinBtn');
  const recvOverall = document.getElementById('recvOverall');
  const recvOverallBar = document.getElementById('recvOverallBar');
  const recvStatus = document.getElementById('recvStatus');
  const recvList = document.getElementById('recvList');

  let ws; // WebSocket
  let pc; // RTCPeerConnection
  let channel; // RTCDataChannel
  let role; // 'sender' | 'receiver'
  let roomId;
  let intentionalClose = false;
  let transferComplete = false;
  let disconnectTimer = null;
  let lastSelectedFiles = null;

  const CHUNK_SIZE = 64 * 1024; // 64KB
  const LOW_WATERMARK = 512 * 1024; // 512KB

  const resetSenderUI = () => {
    roomCodeEl.textContent = '—';
    shareLinkEl.value = '';
    const qr = document.getElementById('qrcode');
    if (qr) qr.innerHTML = '';
    sendProgressBar.style.width = '0%';
    sendProgress.hidden = true;
    sendStatus.textContent = '';
    shareSection.hidden = true;
  };

  const resetReceiverUI = () => {
    recvOverallBar.style.width = '0%';
    recvOverall.hidden = true;
    recvStatus.textContent = '';
    recvList.innerHTML = '';
  };

  const connectWS = () => {
    if (ws && ws.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${location.host}`);
      ws.onopen = () => resolve();
      ws.onerror = reject;
      ws.onmessage = (ev) => {
        const data = JSON.parse(ev.data);
        if (data.type === 'joined') return; // local ack
        if (data.type === 'peer-joined') {
          if (role === 'sender') {
            sendStatus.textContent = 'Receiver joined. Establishing connection…';
            // Create or re-create a peer and start offer if needed
            if (!pc) {
              startSenderPeerAndOffer();
            } else {
              resendOffer();
            }
          }
          return;
        }
        if (data.type === 'peer-left') {
          if (role === 'sender') {
            sendStatus.textContent = 'Receiver left. Waiting for next receiver…';
            // Close current peer to allow clean renegotiation next time
            try { channel && channel.close && channel.close(); } catch(_) {}
            try { pc && pc.close && pc.close(); } catch(_) {}
            channel = null;
            pc = null;
          }
          if (role === 'receiver') recvStatus.textContent = 'Peer left.';
          return;
        }
        if (data.type === 'full') {
          alert('Room is full. Please create a new link or use a new room code.');
          if (role === 'receiver') {
            recvStatus.textContent = 'Room is full. Enter a new room code.';
          }
          return;
        }
        if (data.type === 'offer') {
          if (role !== 'receiver') return;
          handleRemoteOffer(data.sdp);
          return;
        }
        if (data.type === 'answer') {
          if (role !== 'sender') return;
          pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
          return;
        }
        if (data.type === 'ice') {
          pc && pc.addIceCandidate(data.candidate).catch(() => {});
          return;
        }
      };
    });
  };

  const joinRoom = async (id) => {
    await connectWS();
    ws.send(JSON.stringify({ type: 'join', roomId: id, role }));
  };

  const createPeer = () => {
    intentionalClose = false;
    transferComplete = false;
    const config = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
    pc = new RTCPeerConnection(config);
    pc.onicecandidate = (e) => {
      if (e.candidate) ws.send(JSON.stringify({ type: 'ice', candidate: e.candidate }));
    };
    pc.onconnectionstatechange = () => {
      if (intentionalClose || transferComplete) return;
      const st = pc.connectionState;
      if (st === 'disconnected' || st === 'failed') {
        clearTimeout(disconnectTimer);
        disconnectTimer = setTimeout(() => {
          if (!intentionalClose && !transferComplete) {
            if (role === 'sender') sendStatus.textContent = 'Connection lost.';
            if (role === 'receiver') recvStatus.textContent = 'Connection lost.';
          }
        }, 1500);
      } else if (st === 'connected' || st === 'connecting') {
        clearTimeout(disconnectTimer);
      }
    };
  };

  const setupSender = async (files) => {
    resetSenderUI();
    role = 'sender';
    lastSelectedFiles = files;
    // Get room id from server
    const res = await fetch('/api/create-room');
    const j = await res.json();
    roomId = j.roomId;
    const url = new URL(location.href);
    url.searchParams.set('room', roomId);

    roomCodeEl.textContent = roomId;
    shareLinkEl.value = url.toString();
    shareSection.hidden = false;
    createQRCode(url.toString());

    await joinRoom(roomId);
    await startSenderPeerAndOffer();
  };

  const resendOffer = async () => {
    try {
      if (!pc) return;
      // If we already have a localDescription, re-send it; otherwise create a fresh offer
      if (pc.localDescription && pc.localDescription.sdp) {
        ws.send(JSON.stringify({ type: 'offer', sdp: pc.localDescription.sdp }));
        return;
      }
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      ws.send(JSON.stringify({ type: 'offer', sdp: offer.sdp }));
    } catch (_) {}
  };

  const startSenderPeerAndOffer = async () => {
    createPeer();
    channel = pc.createDataChannel('file');
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = LOW_WATERMARK;
    channel.onopen = () => {
      sendStatus.textContent = 'Connected. Sending metadata…';
      const filesToSend = lastSelectedFiles || [];
      if (filesToSend.length === 0) {
        sendStatus.textContent = 'Connected. No files selected.';
        return;
      }
      sendFiles(filesToSend);
    };
    channel.onclose = () => {
      if (intentionalClose || transferComplete) return;
      setTimeout(() => {
        if (!intentionalClose && !transferComplete) {
          sendStatus.textContent = 'Channel closed unexpectedly.';
        }
      }, 300);
    };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    ws.send(JSON.stringify({ type: 'offer', sdp: offer.sdp }));
  };

  const handleRemoteOffer = async (sdp) => {
    createPeer();
    pc.ondatachannel = (ev) => {
      channel = ev.channel;
      channel.binaryType = 'arraybuffer';
      wireReceiver();
    };
    await pc.setRemoteDescription({ type: 'offer', sdp });
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    ws.send(JSON.stringify({ type: 'answer', sdp: answer.sdp }));
  };

  const createQRCode = (text) => {
    const el = document.getElementById('qrcode');
    el.innerHTML = '';
    // eslint-disable-next-line no-undef
    new QRCode(el, { text, width: 160, height: 160 });
  };

  // Sender side transfer
  const sendFiles = async (files) => {
    const list = Array.from(files).map(f => ({ name: f.name, size: f.size, type: f.type || 'application/octet-stream' }));
    const totalBytes = list.reduce((a, b) => a + b.size, 0);
    let sentBytes = 0;

    sendProgress.hidden = false;
    updateSendProgress(0);

    channel.send(JSON.stringify({ t: 'meta', files: list }));

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      channel.send(JSON.stringify({ t: 'file-start', name: file.name, size: file.size, type: file.type || 'application/octet-stream' }));
      let offset = 0;
      while (offset < file.size) {
        // Flow control
        if (channel.bufferedAmount > channel.bufferedAmountLowThreshold) {
          await new Promise(res => {
            const onLow = () => { channel.removeEventListener('bufferedamountlow', onLow); res(); };
            channel.addEventListener('bufferedamountlow', onLow);
          });
        }
        const slice = file.slice(offset, offset + CHUNK_SIZE);
        const buf = await slice.arrayBuffer();
        channel.send(buf);
        offset += buf.byteLength;
        sentBytes += buf.byteLength;
        updateSendProgress((sentBytes / totalBytes) * 100);
      }
      channel.send(JSON.stringify({ t: 'file-end', name: file.name }));
    }
    transferComplete = true;
    sendStatus.textContent = 'All files sent.';
    if (role === 'sender') {
      // Keep the room and link. Close peer and wait for the next receiver.
      setTimeout(() => teardownPeerKeepRoom(), 300);
      setTimeout(() => { sendStatus.textContent = 'Waiting for next receiver…'; }, 600);
    } else {
      // Receiver leaves so room is free for next download
      setTimeout(() => safeLeaveAndCleanup(), 300);
    }
  };

  const updateSendProgress = (pct) => {
    sendProgressBar.style.width = `${pct}%`;
    sendStatus.textContent = `Sending… ${pct.toFixed(1)}%`;
  };

  // Receiver side
  const wireReceiver = () => {
    role === 'receiver' && (recvStatus.textContent = 'Connected. Waiting for files…');
    let expectedFiles = [];
    let currentFile = null;
    let currentChunks = [];
    let receivedBytes = 0;
    let totalBytes = 0;

    recvOverall.hidden = false;
    recvOverallBar.style.width = '0%';
    recvList.innerHTML = '';

    channel.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        try {
          const m = JSON.parse(ev.data);
          if (m.t === 'meta') {
            expectedFiles = m.files || [];
            totalBytes = expectedFiles.reduce((a, b) => a + b.size, 0);
            recvStatus.textContent = `Incoming ${expectedFiles.length} file(s)…`;
          } else if (m.t === 'file-start') {
            currentFile = { name: m.name, size: m.size, type: m.type };
            currentChunks = [];
            addReceivingItem(currentFile.name, currentFile.size);
          } else if (m.t === 'file-end') {
            const blob = new Blob(currentChunks, { type: currentFile.type || 'application/octet-stream' });
            triggerDownload(blob, currentFile.name);
            currentFile = null;
            currentChunks = [];
            // If we've received all bytes announced in meta, auto leave to free the room
            if (receivedBytes >= totalBytes && totalBytes > 0) {
              transferComplete = true;
              recvStatus.textContent = 'All files received.';
              setTimeout(() => safeLeaveAndCleanup(), 300);
            }
          }
        } catch {
          // ignore
        }
      } else {
        // binary chunk
        const buf = ev.data;
        currentChunks.push(buf);
        receivedBytes += buf.byteLength;
        const pct = totalBytes ? (receivedBytes / totalBytes) * 100 : 0;
        recvOverallBar.style.width = `${pct}%`;
        recvStatus.textContent = `Receiving… ${pct.toFixed(1)}%`;
      }
    };
    channel.onclose = () => {
      if (intentionalClose || transferComplete) return;
      setTimeout(() => {
        if (!intentionalClose && !transferComplete) {
          recvStatus.textContent = 'Channel closed unexpectedly.';
        }
      }, 300);
    };
  };

  const safeLeaveAndCleanup = () => {
    intentionalClose = true;
    try { ws && ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'leave' })); } catch (_) {}
    try { channel && channel.close && channel.close(); } catch (_) {}
    try { pc && pc.close && pc.close(); } catch (_) {}
    channel = null;
    pc = null;
    role = null;
    roomId = null;
    clearTimeout(disconnectTimer);
    resetSenderUI();
    resetReceiverUI();
  };

  const teardownPeerKeepRoom = () => {
    try { channel && channel.close && channel.close(); } catch (_) {}
    try { pc && pc.close && pc.close(); } catch (_) {}
    channel = null;
    pc = null;
    // Do not change role, roomId, or ws; we remain in the room with the same link
  };

  // Mark intentional close on tab close/refresh to avoid noise
  window.addEventListener('beforeunload', () => {
    intentionalClose = true;
    try { ws && ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'leave' })); } catch (_) {}
  });

  const addReceivingItem = (name, size) => {
    const li = document.createElement('li');
    const left = document.createElement('div');
    left.textContent = name;
    const right = document.createElement('div');
    right.textContent = humanSize(size);
    li.appendChild(left);
    li.appendChild(right);
    recvList.appendChild(li);
  };

  const triggerDownload = (blob, name) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 0);
  };

  const humanSize = (n) => {
    const units = ['B','KB','MB','GB','TB'];
    let i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return `${n.toFixed(n < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
  };

  // UI wiring
  fileInput.addEventListener('change', () => {
    createLinkBtn.disabled = fileInput.files.length === 0;
    if (fileInput.files && fileInput.files.length > 0) {
      lastSelectedFiles = fileInput.files;
    }
  });

  createLinkBtn.addEventListener('click', async () => {
    if (!fileInput.files.length) return;
    await setupSender(fileInput.files);
  });

  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(shareLinkEl.value);
      copyBtn.textContent = 'Copied';
      setTimeout(() => (copyBtn.textContent = 'Copy'), 1200);
    } catch {}
  });

  joinBtn.addEventListener('click', async () => {
    resetReceiverUI();
    const val = (roomInput.value || '').trim();
    if (!val) return;
    role = 'receiver';
    roomId = val;
    await joinRoom(roomId);
    await handleReceiverFlow();
  });

  const handleReceiverFlow = async () => {
    const params = new URLSearchParams(location.search);
    if (!params.get('room')) {
      // update URL to include the room for better refresh behavior
      const url = new URL(location.href);
      url.searchParams.set('room', roomId);
      history.replaceState({}, '', url);
    }
  };
  
  // Auto-join if a room is present in the URL so downloads start without clicking Join
  (async () => {
    try {
      const params = new URLSearchParams(location.search);
      const roomFromUrl = params.get('room');
      if (roomFromUrl) {
        resetReceiverUI();
        roomInput.value = roomFromUrl;
        role = 'receiver';
        roomId = roomFromUrl;
        recvStatus.textContent = 'Joining room…';
        await joinRoom(roomId);
        await handleReceiverFlow();
      }
    } catch (_) {}
  })();
})();


