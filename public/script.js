const socket = io();

const localVideo = document.getElementById('localVideo');
const remoteVideo = document.getElementById('remoteVideo');
const nextBtn = document.getElementById('nextBtn');
const msgInput = document.getElementById('msgInput');
const sendBtn = document.getElementById('sendBtn');
const chatBox = document.getElementById('chatBox');
const statusText = document.getElementById('status');

// Tombol opsional (pastikan ID-nya ada di index.html jika ingin dipakai)
const toggleCamBtn = document.getElementById('toggleCamBtn');
const toggleMicBtn = document.getElementById('toggleMicBtn');

let localStream = null;
let mediaReadyPromise = null;
let peerConnection = null;
let iceCandidateQueue = [];
let typingTimeout = null;
let typingIndicatorEl = null;
let isSearching = false;

// Ganti URL/username/credential TURN dengan kredensial aktif dari akun TURN Anda bila perlu
const rtcConfig = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        {
            urls: 'turn:openrelay.metered.ca:80',
            username: 'openrelayproject',
            credential: 'openrelayproject'
        },
        {
            urls: 'turn:openrelay.metered.ca:443',
            username: 'openrelayproject',
            credential: 'openrelayproject'
        }
    ]
};

// 1. Minta izin akses kamera & mikrofon (aman dipanggil berulang jika belum siap)
async function initMedia() {
    if (localStream) {
        const hasLiveTrack = localStream.getTracks().some((t) => t.readyState === 'live');
        if (hasLiveTrack) return localStream;
    }

    if (mediaReadyPromise) {
        return mediaReadyPromise;
    }

    mediaReadyPromise = (async () => {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                video: {
                    facingMode: 'user',
                    width: { ideal: 640 },
                    height: { ideal: 480 }
                },
                audio: {
                    echoCancellation: true,
                    noiseSuppression: true
                }
            });

            localStream = stream;
            if (localVideo) {
                localVideo.srcObject = localStream;
                localVideo.muted = true;
                await localVideo.play().catch(() => {});
            }
            statusText.textContent = 'Kamera & mic siap. Klik "Mulai" untuk mencari teman.';
            return localStream;
        } catch (err) {
            localStream = null;
            statusText.textContent = 'Akses kamera/mikrofon ditolak atau tidak tersedia.';
            addSystemMessage('Gagal mengakses kamera/mikrofon. Pastikan izin browser aktif dan situs memakai HTTPS.');
            console.error(err);
            return null;
        } finally {
            mediaReadyPromise = null;
        }
    })();

    return mediaReadyPromise;
}

initMedia();

// 2. Tombol Mulai / Next
nextBtn.addEventListener('click', async () => {
    nextBtn.disabled = true;
    resetChat();

    const stream = await initMedia();
    if (!stream) {
        nextBtn.disabled = false;
        return;
    }

    isSearching = true;
    nextBtn.textContent = 'Next';
    nextBtn.disabled = false;
    socket.emit('find-partner');
});

// 3. Kontrol Kamera & Mikrofon (opsional)
if (toggleCamBtn) {
    toggleCamBtn.addEventListener('click', () => {
        if (!localStream) return;
        const videoTrack = localStream.getVideoTracks()[0];
        if (!videoTrack) return;
        videoTrack.enabled = !videoTrack.enabled;
        toggleCamBtn.textContent = videoTrack.enabled ? 'Matikan Kamera' : 'Nyalakan Kamera';
    });
}

if (toggleMicBtn) {
    toggleMicBtn.addEventListener('click', () => {
        if (!localStream) return;
        const audioTrack = localStream.getAudioTracks()[0];
        if (!audioTrack) return;
        audioTrack.enabled = !audioTrack.enabled;
        toggleMicBtn.textContent = audioTrack.enabled ? 'Mute Mic' : 'Unmute Mic';
    });
}

// 4. Event dari Server
socket.on('waiting', () => {
    statusText.textContent = 'Mencari orang asing...';
    addSystemMessage('Sedang mencari pasangan ngobrol...');
});

socket.on('partner-found', async ({ initiator }) => {
    resetChat();
    isSearching = false;

    const stream = await initMedia();
    if (!stream) {
        addSystemMessage('Kamera/mikrofon belum aktif sehingga panggilan video tidak bisa dimulai.');
        return;
    }

    statusText.textContent = 'Terhubung dengan orang asing!';
    chatBox.innerHTML = '';
    addSystemMessage('Kamu terhubung dengan orang asing. Sapa dia!');
    enableChat(true);

    createPeerConnection();

    if (initiator && peerConnection) {
        try {
            const offer = await peerConnection.createOffer();
            await peerConnection.setLocalDescription(offer);
            socket.emit('webrtc-signal', { type: 'offer', sdp: offer });
        } catch (err) {
            console.error('Gagal membuat offer:', err);
        }
    }
});

socket.on('webrtc-signal', async (data) => {
    if (!data) return;

    // Pastikan kamera/mikrofon siap sebelum memproses offer/answer
    if ((data.type === 'offer' || data.type === 'answer') && !localStream) {
        await initMedia();
    }

    if (!peerConnection) {
        createPeerConnection();
    }

    try {
        if (data.type === 'offer') {
            await peerConnection.setRemoteDescription(new RTCSessionDescription(data.sdp));
            await flushIceCandidateQueue();

            const answer = await peerConnection.createAnswer();
            await peerConnection.setLocalDescription(answer);
            socket.emit('webrtc-signal', { type: 'answer', sdp: answer });
        } else if (data.type === 'answer') {
            await peerConnection.setRemoteDescription(new RTCSessionDescription(data.sdp));
            await flushIceCandidateQueue();
        } else if (data.type === 'candidate' && data.candidate) {
            if (peerConnection.remoteDescription && peerConnection.remoteDescription.type) {
                await peerConnection.addIceCandidate(new RTCIceCandidate(data.candidate));
            } else {
                iceCandidateQueue.push(data.candidate);
            }
        }
    } catch (err) {
        console.error('Error sinyal WebRTC:', err);
    }
});

socket.on('partner-disconnected', () => {
    statusText.textContent = 'Orang asing telah terputus.';
    addSystemMessage('Orang asing meninggalkan obrolan. Klik "Next" untuk mencari lagi.');
    resetChat();
});

socket.on('partner-typing', (isTyping) => {
    if (isTyping) {
        showTypingIndicator();
    } else {
        removeTypingIndicator();
    }
});

// Proses antrean ICE Candidate setelah remoteDescription siap
async function flushIceCandidateQueue() {
    while (iceCandidateQueue.length > 0 && peerConnection) {
        const candidate = iceCandidateQueue.shift();
        try {
            await peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (err) {
            console.error('Gagal menambahkan ICE candidate antrean:', err);
        }
    }
}

// 5. Logika WebRTC PeerConnection
function createPeerConnection() {
    if (peerConnection) {
        peerConnection.close();
        peerConnection = null;
    }

    peerConnection = new RTCPeerConnection(rtcConfig);
    iceCandidateQueue = [];

    if (localStream) {
        localStream.getTracks().forEach((track) => {
            peerConnection.addTrack(track, localStream);
        });
    }

    peerConnection.ontrack = async (event) => {
        const stream = event.streams && event.streams[0]
            ? event.streams[0]
            : (() => {
                const ms = remoteVideo.srcObject instanceof MediaStream ? remoteVideo.srcObject : new MediaStream();
                ms.addTrack(event.track);
                return ms;
            })();

        if (remoteVideo.srcObject !== stream) {
            remoteVideo.srcObject = stream;
        }

        remoteVideo.muted = false;
        try {
            await remoteVideo.play();
        } catch (err) {
            console.warn('Autoplay remoteVideo tertahan, menunggu interaksi pengguna:', err);
        }
    };

    peerConnection.onicecandidate = (event) => {
        if (event.candidate) {
            socket.emit('webrtc-signal', { type: 'candidate', candidate: event.candidate });
        }
    };

    peerConnection.onconnectionstatechange = () => {
        if (!peerConnection) return;
        const state = peerConnection.connectionState;
        if (state === 'connected') {
            statusText.textContent = 'Video & audio terhubung!';
        } else if (state === 'failed') {
            statusText.textContent = 'Koneksi video gagal tersambung.';
            addSystemMessage('Jaringan menghambat koneksi video. Coba klik "Next".');
        }
    };
}

// 6. Logika Chat Teks & Status Mengetik
function sendMessage() {
    const text = msgInput.value.trim();
    if (!text) return;

    addMessage(text, 'me');
    socket.emit('chat-message', text);
    socket.emit('partner-typing', false);
    msgInput.value = '';
}

sendBtn.addEventListener('click', sendMessage);
msgInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') sendMessage();
});

msgInput.addEventListener('input', () => {
    socket.emit('partner-typing', true);
    clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => {
        socket.emit('partner-typing', false);
    }, 1200);
});

socket.on('chat-message', (msg) => {
    removeTypingIndicator();
    addMessage(msg, 'stranger');
});

// Fungsi Bantuan UI
function addMessage(text, sender) {
    const div = document.createElement('div');
    div.classList.add('message', sender === 'me' ? 'msg-me' : 'msg-stranger');
    div.textContent = text;
    chatBox.appendChild(div);
    chatBox.scrollTop = chatBox.scrollHeight;
}

function addSystemMessage(text) {
    const div = document.createElement('div');
    div.classList.add('msg-system');
    div.textContent = text;
    chatBox.appendChild(div);
    chatBox.scrollTop = chatBox.scrollHeight;
}

function showTypingIndicator() {
    if (typingIndicatorEl) return;
    const div = document.createElement('div');
    div.classList.add('msg-system');
    div.textContent = 'Orang asing sedang mengetik...';
    typingIndicatorEl = div;
    chatBox.appendChild(div);
    chatBox.scrollTop = chatBox.scrollHeight;
}

function removeTypingIndicator() {
    if (typingIndicatorEl) {
        typingIndicatorEl.remove();
        typingIndicatorEl = null;
    }
}

function enableChat(enabled) {
    msgInput.disabled = !enabled;
    sendBtn.disabled = !enabled;
    if (enabled) {
        msgInput.focus();
    }
}

function resetChat() {
    enableChat(false);
    removeTypingIndicator();
    clearTimeout(typingTimeout);
    iceCandidateQueue = [];

    if (remoteVideo) {
        remoteVideo.pause();
        remoteVideo.srcObject = null;
    }

    if (peerConnection) {
        peerConnection.ontrack = null;
        peerConnection.onicecandidate = null;
        peerConnection.onconnectionstatechange = null;
        peerConnection.close();
        peerConnection = null;
    }
}
