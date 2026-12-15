'use strict';

const btnCreate = document.getElementById('btnCreate');
const createResult = document.getElementById('createResult');
const createErr = document.getElementById('createErr');
const joinCode = document.getElementById('joinCode');
const btnJoinWatch = document.getElementById('btnJoinWatch');
const btnJoinPlay = document.getElementById('btnJoinPlay');
const joinErr = document.getElementById('joinErr');

btnCreate.addEventListener('click', async () => {
  createErr.textContent = '';
  btnCreate.disabled = true;
  try {
    const res = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not create room');
    createResult.innerHTML =
      'Room code: <b>' + data.code + '</b><br>' +
      'Master PIN: <span class="pin">' + data.masterPin + '</span> (keep private)<br>' +
      '<a href="' + data.masterUrl + '">Open your board (Room Master)</a><br>' +
      '<a href="' + data.boardUrl + '">Watch / spectator link</a><br>' +
      '<a href="' + data.remoteUrl + '">Player (phone) link — share only with players</a>';
    createResult.classList.add('show');
  } catch (e) {
    createErr.textContent = e.message;
  } finally {
    btnCreate.disabled = false;
  }
});

async function join(watch) {
  joinErr.textContent = '';
  const code = joinCode.value.trim().toUpperCase();
  if (code.length < 4) { joinErr.textContent = 'Enter the room code from the host.'; return; }
  try {
    const res = await fetch('/api/rooms/' + encodeURIComponent(code));
    if (!res.ok) throw new Error('Room not found — check the code.');
    location.href = (watch ? '/?room=' : '/remote?room=') + code;
  } catch (e) {
    joinErr.textContent = e.message;
  }
}
btnJoinWatch.addEventListener('click', () => join(true));
btnJoinPlay.addEventListener('click', () => join(false));
joinCode.addEventListener('keydown', (e) => { if (e.key === 'Enter') join(false); });
