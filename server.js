const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: '*',
        methods: ['GET', 'POST']
    }
});

// Menyajikan file statis dari folder 'public'
app.use(express.static('public'));

let waitingUser = null; // Menyimpan user yang sedang menunggu pasangan

io.on('connection', (socket) => {
    console.log('User terhubung:', socket.id);

    // Ketika user menekan tombol "Mulai / Next"
    socket.on('find-partner', () => {
        // Putuskan koneksi dengan partner lama jika ada
        if (socket.partner) {
            socket.partner.emit('partner-disconnected');
            socket.partner.partner = null;
            socket.partner = null;
        }

        // Pastikan waitingUser masih aktif/terhubung dan bukan diri sendiri
        if (waitingUser && waitingUser.connected && waitingUser.id !== socket.id) {
            const partner = waitingUser;
            waitingUser = null;

            socket.partner = partner;
            partner.partner = socket;

            // 'initiator: true' menentukan siapa yang memulai panggilan WebRTC
            socket.emit('partner-found', { initiator: true });
            partner.emit('partner-found', { initiator: false });
        } else {
            // Masukkan ke antrean tunggu
            waitingUser = socket;
            socket.emit('waiting');
        }
    });

    // Meneruskan sinyal WebRTC (Offer, Answer, ICE Candidate)
    socket.on('webrtc-signal', (data) => {
        if (socket.partner) {
            socket.partner.emit('webrtc-signal', data);
        }
    });

    // Meneruskan pesan teks chat (dengan sanitasi sederhana)
    socket.on('chat-message', (msg) => {
        if (socket.partner && typeof msg === 'string' && msg.trim() !== '') {
            socket.partner.emit('chat-message', msg.slice(0, 1000));
        }
    });

    // Meneruskan indikator "sedang mengetik..."
    socket.on('partner-typing', (isTyping) => {
        if (socket.partner) {
            socket.partner.emit('partner-typing', Boolean(isTyping));
        }
    });

    // Ketika user menutup browser / terputus
    socket.on('disconnect', () => {
        console.log('User terputus:', socket.id);
        if (waitingUser && waitingUser.id === socket.id) {
            waitingUser = null;
        }
        if (socket.partner) {
            socket.partner.emit('partner-disconnected');
            socket.partner.partner = null;
            socket.partner = null;
        }
    });
});

// Menggunakan PORT dinamis dari server hosting atau 3000 untuk lokal
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server berjalan di port ${PORT}`);
});