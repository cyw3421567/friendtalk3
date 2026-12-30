const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*", methods: ["GET", "POST"] }
});

const JWT_SECRET = process.env.JWT_SECRET || 'friendtalk-secret-key-2026-change-in-prod';
const PORT = process.env.PORT || 3000;
const DB_PATH = path.join(__dirname, 'db', 'data.json');

// ========== SIMPLE JSON DB ==========
let db = {
  users: [],
  friend_requests: [],
  friendships: [],
  chats: [],
  chat_members: [],
  messages: []
};

function loadDB() {
  try {
    if (fs.existsSync(DB_PATH)) {
      db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
    }
  } catch (e) {
    console.error('DB load error', e);
  }
}

function saveDB() {
  try {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
  } catch (e) {
    console.error('DB save error', e);
  }
}

loadDB();

// helpers
const findUser = (id) => db.users.find(u => u.id === id);
const findUserByUsername = (username) => db.users.find(u => u.username === username.toLowerCase());

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Auth middleware
function authMiddleware(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: '인증 필요' });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch {
    return res.status(401).json({ error: '유효하지 않은 토큰' });
  }
}

// ========== AUTH ==========
app.post('/api/register', (req, res) => {
  const { username, password, displayName } = req.body;
  if (!username || !password || !displayName) {
    return res.status(400).json({ error: '모든 필드를 입력해주세요' });
  }
  if (username.length < 3 || password.length < 4) {
    return res.status(400).json({ error: '아이디 3자 이상, 비밀번호 4자 이상' });
  }
  if (findUserByUsername(username)) {
    return res.status(400).json({ error: '이미 존재하는 아이디입니다' });
  }
  const id = uuidv4();
  const hash = bcrypt.hashSync(password, 10);
  const user = {
    id,
    username: username.toLowerCase(),
    password: hash,
    display_name: displayName,
    created_at: new Date().toISOString()
  };
  db.users.push(user);
  saveDB();
  const token = jwt.sign({ id, username: user.username, displayName }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, user: { id, username: user.username, displayName } });
});

app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: '아이디와 비밀번호를 입력해주세요' });
  const user = findUserByUsername(username);
  if (!user || !bcrypt.compareSync(password, user.password)) {
    return res.status(401).json({ error: '아이디 또는 비밀번호가 틀렸습니다' });
  }
  const token = jwt.sign({ id: user.id, username: user.username, displayName: user.display_name }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, user: { id: user.id, username: user.username, displayName: user.display_name } });
});

app.get('/api/me', authMiddleware, (req, res) => {
  const user = findUser(req.user.id);
  if (!user) return res.status(404).json({ error: '사용자 없음' });
  res.json({ id: user.id, username: user.username, displayName: user.display_name });
});

// ========== FRIENDS ==========
app.get('/api/users/search', authMiddleware, (req, res) => {
  const q = (req.query.q || '').toLowerCase();
  if (q.length < 1) return res.json([]);
  const users = db.users
    .filter(u => u.id !== req.user.id && (u.username.includes(q) || u.display_name.toLowerCase().includes(q)))
    .slice(0, 20)
    .map(u => ({ id: u.id, username: u.username, displayName: u.display_name }));
  res.json(users);
});

app.post('/api/friends/request', authMiddleware, (req, res) => {
  const { toUserId } = req.body;
  if (!toUserId || toUserId === req.user.id) return res.status(400).json({ error: '잘못된 요청' });
  if (!findUser(toUserId)) return res.status(404).json({ error: '사용자를 찾을 수 없습니다' });

  const alreadyFriends = db.friendships.some(f =>
    (f.user1_id === req.user.id && f.user2_id === toUserId) ||
    (f.user1_id === toUserId && f.user2_id === req.user.id)
  );
  if (alreadyFriends) return res.status(400).json({ error: '이미 친구입니다' });

  const existing = db.friend_requests.find(r =>
    ((r.from_user_id === req.user.id && r.to_user_id === toUserId) ||
     (r.from_user_id === toUserId && r.to_user_id === req.user.id)) &&
    r.status === 'pending'
  );
  if (existing) return res.status(400).json({ error: '이미 친구 요청이 있습니다' });

  const id = uuidv4();
  db.friend_requests.push({
    id,
    from_user_id: req.user.id,
    to_user_id: toUserId,
    status: 'pending',
    created_at: new Date().toISOString()
  });
  saveDB();

  const fromUser = findUser(req.user.id);
  io.to(`user:${toUserId}`).emit('friend_request', {
    id,
    fromUserId: req.user.id,
    fromDisplayName: fromUser.display_name,
    status: 'pending'
  });

  res.json({ success: true, id });
});

app.get('/api/friends/requests', authMiddleware, (req, res) => {
  const requests = db.friend_requests
    .filter(r => r.to_user_id === req.user.id && r.status === 'pending')
    .map(r => {
      const u = findUser(r.from_user_id);
      return {
        id: r.id,
        fromUserId: r.from_user_id,
        status: r.status,
        createdAt: r.created_at,
        username: u?.username,
        displayName: u?.display_name
      };
    })
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json(requests);
});

app.post('/api/friends/respond', authMiddleware, (req, res) => {
  const { requestId, accept } = req.body;
  const request = db.friend_requests.find(r => r.id === requestId && r.to_user_id === req.user.id && r.status === 'pending');
  if (!request) return res.status(404).json({ error: '요청을 찾을 수 없습니다' });

  if (accept) {
    request.status = 'accepted';
    const fid = uuidv4();
    db.friendships.push({
      id: fid,
      user1_id: request.from_user_id,
      user2_id: request.to_user_id,
      created_at: new Date().toISOString()
    });

    // create private chat
    const chatId = uuidv4();
    db.chats.push({
      id: chatId,
      type: 'private',
      name: null,
      created_by: req.user.id,
      created_at: new Date().toISOString()
    });
    db.chat_members.push(
      { chat_id: chatId, user_id: request.from_user_id, joined_at: new Date().toISOString() },
      { chat_id: chatId, user_id: request.to_user_id, joined_at: new Date().toISOString() }
    );

    io.to(`user:${request.from_user_id}`).emit('friend_accepted', {
      userId: req.user.id,
      displayName: req.user.displayName
    });
  } else {
    request.status = 'rejected';
  }
  saveDB();
  res.json({ success: true });
});

app.get('/api/friends', authMiddleware, (req, res) => {
  const friends = db.friendships
    .filter(f => f.user1_id === req.user.id || f.user2_id === req.user.id)
    .map(f => {
      const friendId = f.user1_id === req.user.id ? f.user2_id : f.user1_id;
      const u = findUser(friendId);
      // find private chat
      const privateChat = db.chats.find(c => c.type === 'private' &&
        db.chat_members.some(m => m.chat_id === c.id && m.user_id === req.user.id) &&
        db.chat_members.some(m => m.chat_id === c.id && m.user_id === friendId)
      );
      return {
        id: u.id,
        username: u.username,
        displayName: u.display_name,
        privateChatId: privateChat?.id || null
      };
    })
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'ko'));
  res.json(friends);
});

// ========== CHATS ==========
app.get('/api/chats', authMiddleware, (req, res) => {
  const myChatIds = db.chat_members
    .filter(m => m.user_id === req.user.id)
    .map(m => m.chat_id);

  const chats = myChatIds.map(chatId => {
    const c = db.chats.find(ch => ch.id === chatId);
    if (!c) return null;
    const msgs = db.messages.filter(m => m.chat_id === chatId).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    const lastMsg = msgs[0];
    let extra = {};
    if (c.type === 'private') {
      const otherMember = db.chat_members.find(m => m.chat_id === chatId && m.user_id !== req.user.id);
      const other = otherMember ? findUser(otherMember.user_id) : null;
      extra.otherUser = other ? { id: other.id, displayName: other.display_name, username: other.username } : null;
    } else {
      extra.memberCount = db.chat_members.filter(m => m.chat_id === chatId).length;
    }
    return {
      id: c.id,
      type: c.type,
      name: c.name,
      createdAt: c.created_at,
      lastMessage: lastMsg?.content || null,
      lastMessageAt: lastMsg?.created_at || null,
      ...extra
    };
  }).filter(Boolean)
    .sort((a, b) => {
      if (!a.lastMessageAt) return 1;
      if (!b.lastMessageAt) return -1;
      return new Date(b.lastMessageAt) - new Date(a.lastMessageAt);
    });

  res.json(chats);
});

app.post('/api/chats/group', authMiddleware, (req, res) => {
  const { name, memberIds } = req.body;
  if (!name || !Array.isArray(memberIds) || memberIds.length < 1) {
    return res.status(400).json({ error: '그룹 이름과 최소 1명의 멤버가 필요합니다' });
  }
  for (const mid of memberIds) {
    const isFriend = db.friendships.some(f =>
      (f.user1_id === req.user.id && f.user2_id === mid) ||
      (f.user1_id === mid && f.user2_id === req.user.id)
    );
    if (!isFriend) return res.status(400).json({ error: '친구가 아닌 사용자가 포함되어 있습니다' });
  }

  const chatId = uuidv4();
  db.chats.push({
    id: chatId,
    type: 'group',
    name,
    created_by: req.user.id,
    created_at: new Date().toISOString()
  });

  const allMembers = [req.user.id, ...memberIds];
  for (const mid of allMembers) {
    db.chat_members.push({
      chat_id: chatId,
      user_id: mid,
      joined_at: new Date().toISOString()
    });
  }
  saveDB();

  for (const mid of memberIds) {
    io.to(`user:${mid}`).emit('new_group', { chatId, name, createdBy: req.user.displayName });
  }

  res.json({ id: chatId, name, type: 'group' });
});

app.get('/api/chats/:chatId/messages', authMiddleware, (req, res) => {
  const { chatId } = req.params;
  const isMember = db.chat_members.some(m => m.chat_id === chatId && m.user_id === req.user.id);
  if (!isMember) return res.status(403).json({ error: '접근 권한 없음' });

  const messages = db.messages
    .filter(m => m.chat_id === chatId)
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
    .slice(-200)
    .map(m => {
      const sender = findUser(m.sender_id);
      return {
        id: m.id,
        content: m.content,
        createdAt: m.created_at,
        senderId: m.sender_id,
        senderName: sender?.display_name,
        senderUsername: sender?.username
      };
    });
  res.json(messages);
});

app.get('/api/chats/:chatId/members', authMiddleware, (req, res) => {
  const { chatId } = req.params;
  const isMember = db.chat_members.some(m => m.chat_id === chatId && m.user_id === req.user.id);
  if (!isMember) return res.status(403).json({ error: '접근 권한 없음' });

  const members = db.chat_members
    .filter(m => m.chat_id === chatId)
    .map(m => {
      const u = findUser(m.user_id);
      return { id: u.id, username: u.username, displayName: u.display_name };
    });
  res.json(members);
});

// ========== SOCKET.IO ==========
const onlineUsers = new Map();

io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) return next(new Error('인증 필요'));
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    socket.user = decoded;
    next();
  } catch {
    next(new Error('유효하지 않은 토큰'));
  }
});

io.on('connection', (socket) => {
  const userId = socket.user.id;
  onlineUsers.set(userId, socket.id);
  socket.join(`user:${userId}`);

  // join all user's chats
  db.chat_members
    .filter(m => m.user_id === userId)
    .forEach(m => socket.join(`chat:${m.chat_id}`));

  // notify friends online
  const friendIds = db.friendships
    .filter(f => f.user1_id === userId || f.user2_id === userId)
    .map(f => f.user1_id === userId ? f.user2_id : f.user1_id);
  friendIds.forEach(fid => {
    io.to(`user:${fid}`).emit('user_online', { userId });
  });

  socket.on('send_message', (data) => {
    const { chatId, content } = data;
    if (!chatId || !content || !content.trim()) return;

    const isMember = db.chat_members.some(m => m.chat_id === chatId && m.user_id === userId);
    if (!isMember) return;

    const msgId = uuidv4();
    const now = new Date().toISOString();
    db.messages.push({
      id: msgId,
      chat_id: chatId,
      sender_id: userId,
      content: content.trim(),
      created_at: now
    });
    saveDB();

    const message = {
      id: msgId,
      chatId,
      content: content.trim(),
      senderId: userId,
      senderName: socket.user.displayName,
      senderUsername: socket.user.username,
      createdAt: now
    };

    io.to(`chat:${chatId}`).emit('new_message', message);
  });

  socket.on('join_chat', (chatId) => {
    const isMember = db.chat_members.some(m => m.chat_id === chatId && m.user_id === userId);
    if (isMember) socket.join(`chat:${chatId}`);
  });

  socket.on('typing', (data) => {
    const { chatId } = data;
    socket.to(`chat:${chatId}`).emit('user_typing', {
      chatId,
      userId,
      displayName: socket.user.displayName
    });
  });

  socket.on('disconnect', () => {
    onlineUsers.delete(userId);
    friendIds.forEach(fid => {
      io.to(`user:${fid}`).emit('user_offline', { userId });
    });
  });
});

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

server.listen(PORT, () => {
  console.log(`🚀 친구톡 서버 실행 중: http://localhost:${PORT}`);
  console.log(`   데이터 저장 위치: ${DB_PATH}`);
});
