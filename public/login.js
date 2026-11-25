const form = document.getElementById('login');
const error = document.getElementById('error');
const button = form.querySelector('button');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  error.textContent = '';
  button.disabled = true;
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: form.username.value, password: form.password.value }),
    });
    if (res.ok) {
      location.replace('/');
      return;
    }
    const data = await res.json().catch(() => ({}));
    error.textContent =
      res.status === 429
        ? `Too many attempts. Try again in ${data.retryAfter} seconds.`
        : data.error || 'Could not log in.';
    form.password.select();
  } catch {
    error.textContent = 'Could not reach the server.';
  } finally {
    button.disabled = false;
  }
});
