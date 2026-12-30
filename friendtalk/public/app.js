// 친구톡 Frontend
const API = '';
let token = localStorage.getItem('ft_token');
let currentUser = null;
let socket = null;
let currentChatId = null;
let friends = [];
let chats = [];
let typingTimeout = null;

// ========== DOM ==========
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

// ========== AUTH ==========
function showAuthError(msg) {
  const el = $('#auth-error');
  el.textContent = msg;
  el.classList.remove('hidden');
}

function hideAuthError() {
  $('#auth-error').classList.add('hidden');
}

$$('.auth-tabs .tab').forEach(tab => {
  tab.addEventListener('click', () => {
    $$('.auth-tabs .tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    const isLogin = tab.dataset.tab === 'login';
    $('#login-form').classList.toggle('hidden', !isLogin);
    $('#register-form').classList.toggle('hidden', isLogin);
    hideAuthError();
  });
});

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  hideAuthError();
  const username = $('#login-username').value.trim();
  const password = $('#login-password').value;
  try {
    const res = await fetch(`${API}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '로그인 실패');
    onLogin(data);
  } catch (err) {
    showAuthError(err.message);
  }
});

$('#register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  hideAuthError();
  const username = $('#reg-username').value.trim();
  const displayName = $('#reg-displayname').value.trim();
  const password = $('#reg-password').value;
  try {
    const res = await fetch(`${API}/api/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, displayName })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '회원가입 실패');
    onLogin(data);
  } catch (err) {
    showAuthError(err.message);
  }
});

function onLogin(data) {
  token = data.token;
  currentUser = data.user;
  localStorage.setItem('ft_token', token);
  localStorage.setItem('ft_user', JSON.stringify(currentUser));
  initApp();
}

function logout() {
  token = null;
  currentUser = null;
  localStorage.removeItem('ft_token');
  localStorage.removeItem('ft_user');
  if (socket) socket.disconnect();
  $('#main-screen').classList.add('hidden');
  $('#auth-screen').classList.remove('hidden');
}

// ========== INIT ==========
async function initApp() {
  $('#auth-screen').classList.add('hidden');
  $('#main-screen').classList.remove('hidden');

  $('#my-name').textContent = currentUser.displayName;
  $('#my-avatar').textContent = currentUser.displayName[0].toUpperCase();

  connectSocket();
  await loadFriends();
  await loadChats();
  await loadRequests();
}

function connectSocket() {
  socket = io({
    auth: { token }
  });

  socket.on('connect', () => {
    console.log('소켓 연결됨');
  });

  socket.on('new_message', (msg) => {
    if (msg.chatId === currentChatId) {
      appendMessage(msg);
      scrollToBottom();
    }
    // update chat list preview
    loadChats();
  });

  socket.on('friend_request', () => {
    loadRequests();
  });

  socket.on('friend_accepted', () => {
    loadFriends();
    loadChats();
  });

  socket.on('new_group', () => {
    loadChats();
  });

  socket.on('user_typing', (data) => {
    if (data.chatId === currentChatId && data.userId !== currentUser.id) {
      const el = $('#typing-indicator');
      el.innerHTML = `<strong>${data.displayName}</strong> 님이 입력 중...`;
      el.classList.remove('hidden');
      clearTimeout(typingTimeout);
      typingTimeout = setTimeout(() => el.classList.add('hidden'), 2000);
    }
  });
}

// ========== API HELPERS ==========
async function api(path, options = {}) {
  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
      ...(options.headers || {})
    }
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '요청 실패');
  return data;
}

// ========== FRIENDS ==========
async function loadFriends() {
  friends = await api('/api/friends');
  renderFriends();
}

function renderFriends() {
  const list = $('#friends-list');
  if (friends.length === 0) {
    list.innerHTML = '<div class="empty-state">아직 친구가 없습니다<br>위에서 검색해서 친구를 추가해보세요!</div>';
    return;
  }
  list.innerHTML = friends.map(f => `
    <div class="list-item" data-friend-id="${f.id}" data-chat-id="${f.privateChatId || ''}">
      <div class="avatar small">${f.displayName[0].toUpperCase()}</div>
      <div class="info">
        <div class="name">${escapeHtml(f.displayName)}</div>
        <div class="preview">@${escapeHtml(f.username)}</div>
      </div>
    </div>
  `).join('');

  list.querySelectorAll('.list-item').forEach(item => {
    item.addEventListener('click', () => {
      const chatId = item.dataset.chatId;
      if (chatId) openChat(chatId);
      else {
        // fallback: maybe create? but should exist
        loadChats().then(() => {
          const c = chats.find(c => c.type === 'private' && c.otherUser?.id === item.dataset.friendId);
          if (c) openChat(c.id);
        });
      }
    });
  });
}

// Search users
let searchTimeout;
$('#friend-search').addEventListener('input', (e) => {
  clearTimeout(searchTimeout);
  const q = e.target.value.trim();
  if (q.length < 1) {
    $('#search-results').innerHTML = '';
    return;
  }
  searchTimeout = setTimeout(async () => {
    try {
      const users = await api(`/api/users/search?q=${encodeURIComponent(q)}`);
      const results = $('#search-results');
      if (users.length === 0) {
        results.innerHTML = '<div class="empty-state">검색 결과 없음</div>';
        return;
      }
      results.innerHTML = users.map(u => {
        const isFriend = friends.some(f => f.id === u.id);
        return `
          <div class="list-item">
            <div class="avatar small">${u.displayName[0].toUpperCase()}</div>
            <div class="info">
              <div class="name">${escapeHtml(u.displayName)}</div>
              <div class="preview">@${escapeHtml(u.username)}</div>
            </div>
            <div class="actions">
              ${isFriend 
                ? '<span style="font-size:12px;color:var(--success)">친구</span>'
                : `<button class="btn-accept" data-user-id="${u.id}">친구 요청</button>`
              }
            </div>
          </div>
        `;
      }).join('');

      results.querySelectorAll('.btn-accept').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          try {
            await api('/api/friends/request', {
              method: 'POST',
              body: JSON.stringify({ toUserId: btn.dataset.userId })
            });
            btn.textContent = '요청됨';
            btn.disabled = true;
            btn.style.background = 'var(--bg-tertiary)';
          } catch (err) {
            alert(err.message);
          }
        });
      });
    } catch (err) {
      console.error(err);
    }
  }, 300);
});

// ========== REQUESTS ==========
async function loadRequests() {
  try {
    const requests = await api('/api/friends/requests');
    const badge = $('#request-badge');
    if (requests.length > 0) {
      badge.textContent = requests.length;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }

    const list = $('#requests-list');
    const noReq = $('#no-requests');
    if (requests.length === 0) {
      list.innerHTML = '';
      noReq.classList.remove('hidden');
      return;
    }
    noReq.classList.add('hidden');
    list.innerHTML = requests.map(r => `
      <div class="list-item">
        <div class="avatar small">${r.displayName[0].toUpperCase()}</div>
        <div class="info">
          <div class="name">${escapeHtml(r.displayName)}</div>
          <div class="preview">@${escapeHtml(r.username)}</div>
        </div>
        <div class="actions">
          <button class="btn-accept" data-id="${r.id}">수락</button>
          <button class="btn-reject" data-id="${r.id}">거절</button>
        </div>
      </div>
    `).join('');

    list.querySelectorAll('.btn-accept').forEach(btn => {
      btn.addEventListener('click', async () => {
        await api('/api/friends/respond', {
          method: 'POST',
          body: JSON.stringify({ requestId: btn.dataset.id, accept: true })
        });
        await loadRequests();
        await loadFriends();
        await loadChats();
      });
    });
    list.querySelectorAll('.btn-reject').forEach(btn => {
      btn.addEventListener('click', async () => {
        await api('/api/friends/respond', {
          method: 'POST',
          body: JSON.stringify({ requestId: btn.dataset.id, accept: false })
        });
        await loadRequests();
      });
    });
  } catch (err) {
    console.error(err);
  }
}

// ========== CHATS ==========
async function loadChats() {
  chats = await api('/api/chats');
  renderChats();
}

function renderChats() {
  const list = $('#chat-list');
  if (chats.length === 0) {
    list.innerHTML = '<div class="empty-state">채팅방이 없습니다<br>친구를 추가하거나 그룹을 만들어보세요</div>';
    return;
  }
  list.innerHTML = chats.map(c => {
    const name = c.type === 'private' 
      ? (c.otherUser?.displayName || '알 수 없음')
      : c.name;
    const preview = c.lastMessage || (c.type === 'group' ? `멤버 ${c.memberCount}명` : '대화를 시작해보세요');
    const initial = name[0]?.toUpperCase() || '?';
    return `
      <div class="list-item ${c.id === currentChatId ? 'active' : ''}" data-chat-id="${c.id}">
        <div class="avatar small">${initial}</div>
        <div class="info">
          <div class="name">${escapeHtml(name)} ${c.type === 'group' ? '👥' : ''}</div>
          <div class="preview">${escapeHtml(preview)}</div>
        </div>
      </div>
    `;
  }).join('');

  list.querySelectorAll('.list-item').forEach(item => {
    item.addEventListener('click', () => openChat(item.dataset.chatId));
  });
}

async function openChat(chatId) {
  currentChatId = chatId;
  const chat = chats.find(c => c.id === chatId);
  if (!chat) {
    await loadChats();
    return openChat(chatId);
  }

  $('#no-chat').classList.add('hidden');
  $('#active-chat').classList.remove('hidden');

  // mobile: hide sidebar
  if (window.innerWidth <= 768) {
    $('#sidebar').classList.add('hidden-mobile');
  }

  const name = chat.type === 'private' 
    ? (chat.otherUser?.displayName || '알 수 없음')
    : chat.name;
  $('#chat-name').textContent = name;
  $('#chat-avatar').textContent = name[0]?.toUpperCase() || '?';
  $('#chat-sub').textContent = chat.type === 'group' 
    ? `그룹 · 멤버 ${chat.memberCount}명` 
    : `@${chat.otherUser?.username || ''}`;

  $('#members-btn').classList.toggle('hidden', chat.type !== 'group');

  // highlight in list
  $$('#chat-list .list-item').forEach(el => {
    el.classList.toggle('active', el.dataset.chatId === chatId);
  });

  // load messages
  const messages = await api(`/api/chats/${chatId}/messages`);
  const container = $('#messages');
  container.innerHTML = '';
  messages.forEach(m => appendMessage(m));
  scrollToBottom();

  // join room
  if (socket) socket.emit('join_chat', chatId);
}

function appendMessage(msg) {
  const isMine = msg.senderId === currentUser.id;
  const div = document.createElement('div');
  div.className = `message ${isMine ? 'mine' : 'theirs'}`;
  
  let html = '';
  if (!isMine && chats.find(c => c.id === currentChatId)?.type === 'group') {
    html += `<div class="sender">${escapeHtml(msg.senderName)}</div>`;
  }
  html += escapeHtml(msg.content);
  const time = new Date(msg.createdAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  html += `<div class="time">${time}</div>`;
  div.innerHTML = html;
  $('#messages').appendChild(div);
}

function scrollToBottom() {
  const el = $('#messages');
  el.scrollTop = el.scrollHeight;
}

// Send message
$('#message-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('#message-input');
  const content = input.value.trim();
  if (!content || !currentChatId || !socket) return;
  socket.emit('send_message', { chatId: currentChatId, content });
  input.value = '';
});

// Typing indicator
$('#message-input').addEventListener('input', () => {
  if (socket && currentChatId) {
    socket.emit('typing', { chatId: currentChatId });
  }
});

// ========== GROUP ==========
$('#new-group-btn').addEventListener('click', () => {
  if (friends.length === 0) {
    alert('그룹을 만들려면 먼저 친구가 필요합니다!');
    return;
  }
  const list = $('#group-friends-list');
  list.innerHTML = friends.map(f => `
    <label class="checkbox-item">
      <input type="checkbox" value="${f.id}">
      <div class="avatar small">${f.displayName[0].toUpperCase()}</div>
      <span>${escapeHtml(f.displayName)}</span>
    </label>
  `).join('');
  $('#group-name').value = '';
  $('#modal-overlay').classList.remove('hidden');
  $('#group-modal').classList.remove('hidden');
  $('#members-modal').classList.add('hidden');
});

$('#cancel-group').addEventListener('click', () => {
  $('#modal-overlay').classList.add('hidden');
});

$('#create-group').addEventListener('click', async () => {
  const name = $('#group-name').value.trim();
  if (!name) return alert('그룹 이름을 입력해주세요');
  const memberIds = [...$$('#group-friends-list input:checked')].map(el => el.value);
  if (memberIds.length === 0) return alert('최소 1명의 친구를 선택해주세요');
  try {
    const chat = await api('/api/chats/group', {
      method: 'POST',
      body: JSON.stringify({ name, memberIds })
    });
    $('#modal-overlay').classList.add('hidden');
    await loadChats();
    openChat(chat.id);
  } catch (err) {
    alert(err.message);
  }
});

// Members modal
$('#members-btn').addEventListener('click', async () => {
  if (!currentChatId) return;
  try {
    const members = await api(`/api/chats/${currentChatId}/members`);
    $('#members-list').innerHTML = members.map(m => `
      <div class="list-item">
        <div class="avatar small">${m.displayName[0].toUpperCase()}</div>
        <div class="info">
          <div class="name">${escapeHtml(m.displayName)}</div>
          <div class="preview">@${escapeHtml(m.username)}</div>
        </div>
      </div>
    `).join('');
    $('#modal-overlay').classList.remove('hidden');
    $('#group-modal').classList.add('hidden');
    $('#members-modal').classList.remove('hidden');
  } catch (err) {
    alert(err.message);
  }
});

$('#close-members').addEventListener('click', () => {
  $('#modal-overlay').classList.add('hidden');
});

// ========== SIDEBAR TABS ==========
$$('.side-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    $$('.side-tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    const panel = tab.dataset.panel;
    $$('.panel').forEach(p => p.classList.add('hidden'));
    $(`#panel-${panel}`).classList.remove('hidden');
  });
});

// Logout
$('#logout-btn').addEventListener('click', logout);

// Mobile back
$('#back-btn').addEventListener('click', () => {
  $('#sidebar').classList.remove('hidden-mobile');
  currentChatId = null;
  $('#active-chat').classList.add('hidden');
  $('#no-chat').classList.remove('hidden');
});

// ========== UTILS ==========
function escapeHtml(str) {
  if (!str) return '';
  return str.replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
}

// ========== BOOT ==========
(async () => {
  if (token) {
    try {
      currentUser = JSON.parse(localStorage.getItem('ft_user'));
      // verify token
      await api('/api/me');
      initApp();
    } catch {
      logout();
    }
  }
})();
