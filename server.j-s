const express = require("express");
const http = require("http");
const { WebSocketServer } = require("ws");

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Friends Call</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: #14161f; color: #fff; height: 100vh; }
    #join { height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; }
    #join input, #join select, #join button { font-size: 18px; padding: 12px 18px; border-radius: 10px; border: none; width: 260px; }
    #join button { background: #5b6cff; color: #fff; cursor: pointer; }
    #error { color: #ff7b7b; min-height: 20px; }
    #call { display: none; height: 100%; flex-direction: column; }
    #videos { flex: 1; display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 8px; padding: 8px; overflow: auto; }
    .tile { position: relative; background: #000; border-radius: 10px; overflow: hidden; min-height: 200px; }
    .tile video { width: 100%; height: 100%; object-fit: cover; }
    .tile span { position: absolute; left: 8px; bottom: 8px; background: rgba(0,0,0,.6); padding: 2px 8px; border-radius: 6px; font-size: 14px; }
    #controls { display: flex; gap: 10px; justify-content: center; padding: 10px; }
    #controls button { font-size: 16px; padding: 10px 18px; border: none; border-radius: 10px; background: #2a2e44; color: #fff; cursor: pointer; }
    #controls .leave { background: #d9435a; }
  </style>
</head>
<body>

  <div id="join">
    <h1>Friends Call</h1>
    <input id="name" placeholder="Your name" autofocus>
    <select id="room">
      <option value="room1">Room 1</option>
      <option value="room2">Room 2</option>
      <option value="room3">Room 3 (code needed)</option>
    </select>
    <input id="code" placeholder="Room 3 code" style="display:none">
    <div id="error"></div>
    <button id="go">Join call</button>
  </div>

  <div id="call">
    <div id="videos"></div>
    <div id="controls">
      <button id="mute">Mute</button>
      <button id="cam">Camera off</button>
      <button class="leave" id="leave">Leave</button>
    </div>
  </div>

  <script>
    const roomSelect = document.getElementById("room");
    const codeInput = document.getElementById("code");
    const errorBox = document.getElementById("error");
    const videos = document.getElementById("videos");

    roomSelect.onchange = () => {
      codeInput.style.display = roomSelect.value === "room3" ? "block" : "none";
      errorBox.textContent = "";
    };

    const peers = {};
    let ws, localStream, myId;
    const rtcConfig = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };

    function addTile(id, name, stream, muted) {
      let tile = document.getElementById("tile-" + id);
      if (!tile) {
        tile = document.createElement("div");
        tile.className = "tile";
        tile.id = "tile-" + id;
        tile.innerHTML = "<video autoplay playsinline></video><span></span>";
        videos.appendChild(tile);
      }
      const v = tile.querySelector("video");
      v.srcObject = stream;
      v.muted = !!muted;
      tile.querySelector("span").textContent = name;
    }

    function removeTile(id) {
      const t = document.getElementById("tile-" + id);
      if (t) t.remove();
      if (peers[id]) { peers[id].close(); delete peers[id]; }
    }

    function makePeer(id, name) {
      const pc = new RTCPeerConnection(rtcConfig);
      peers[id] = pc;
      localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
      pc.onicecandidate = (e) => {
        if (e.candidate) ws.send(JSON.stringify({ type: "ice", to: id, candidate: e.candidate }));
      };
      pc.ontrack = (e) => addTile(id, name, e.streams[0], false);
      return pc;
    }

    async function joinCall() {
      const name = document.getElementById("name").value.trim();
      if (!name) return;
      errorBox.textContent = "";

      try {
        localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      } catch (e) {
        errorBox.textContent = "Allow camera and microphone to join.";
        return;
      }

      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(proto + "://" + location.host);

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: "join", room: roomSelect.value, name, code: codeInput.value.trim() }));
      };

      ws.onmessage = async (event) => {
        const msg = JSON.parse(event.data);

        if (msg.type === "error") {
          errorBox.textContent = msg.message;
          localStream.getTracks().forEach((t) => t.stop());
          ws.close();
          return;
        }

        if (msg.type === "joined") {
          myId = msg.id;
          document.getElementById("join").style.display = "none";
          document.getElementById("call").style.display = "flex";
          addTile("me", name + " (you)", localStream, true);
          for (const p of msg.peers) {
            const pc = makePeer(p.id, p.name);
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            ws.send(JSON.stringify({ type: "offer", to: p.id, offer }));
          }
        }

        if (msg.type === "offer") {
          const pc = makePeer(msg.from, msg.name);
          await pc.setRemoteDescription(msg.offer);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          ws.send(JSON.stringify({ type: "answer", to: msg.from, answer }));
        }

        if (msg.type === "answer" && peers[msg.from]) {
          await peers[msg.from].setRemoteDescription(msg.answer);
        }

        if (msg.type === "ice" && peers[msg.from]) {
          try { await peers[msg.from].addIceCandidate(msg.candidate); } catch {}
        }

        if (msg.type === "left") removeTile(msg.id);
      };
    }

    document.getElementById("go").onclick = joinCall;
    document.getElementById("name").addEventListener("keydown", (e) => { if (e.key === "Enter") joinCall(); });
    codeInput.addEventListener("keydown", (e) => { if (e.key === "Enter") joinCall(); });

    document.getElementById("mute").onclick = (e) => {
      const t = localStream.getAudioTracks()[0];
      t.enabled = !t.enabled;
      e.target.textContent = t.enabled ? "Mute" : "Unmute";
    };
    document.getElementById("cam").onclick = (e) => {
      const t = localStream.getVideoTracks()[0];
      t.enabled = !t.enabled;
      e.target.textContent = t.enabled ? "Camera off" : "Camera on";
    };
    document.getElementById("leave").onclick = () => location.reload();
  </script>
</body>
</html>`;

const app = express();
app.get("/", (req, res) => res.type("html").send(PAGE));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const ROOM3_CODE = "1201";
const VALID_ROOMS = ["room1", "room2", "room3"];
const rooms = {};
let nextId = 1;

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

wss.on("connection", (ws) => {
  ws.id = String(nextId++);
  ws.room = null;

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === "join") {
      if (!VALID_ROOMS.includes(msg.room)) return;
      if (msg.room === "room3" && msg.code !== ROOM3_CODE) {
        send(ws, { type: "error", message: "Wrong code for Room 3." });
        return;
      }
      ws.room = msg.room;
      ws.name = String(msg.name || "Guest").slice(0, 30);
      rooms[ws.room] = rooms[ws.room] || new Map();
      const room = rooms[ws.room];

      const others = [...room.values()].map((p) => ({ id: p.id, name: p.name }));
      send(ws, { type: "joined", id: ws.id, peers: others });

      room.set(ws.id, ws);
    }

    if (["offer", "answer", "ice"].includes(msg.type) && ws.room) {
      const target = rooms[ws.room] && rooms[ws.room].get(msg.to);
      if (target) send(target, { ...msg, from: ws.id, name: ws.name });
    }
  });

  ws.on("close", () => {
    if (ws.room && rooms[ws.room]) {
      rooms[ws.room].delete(ws.id);
      for (const p of rooms[ws.room].values()) {
        send(p, { type: "left", id: ws.id });
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log("Running on port " + PORT));
