import { api } from './common.js';

const form = document.getElementById('loginForm');
const email = document.getElementById('email');
const password = document.getElementById('password');
const errorBox = document.getElementById('loginError');
const button = document.getElementById('loginBtn');

(async () => {
  try {
    const { owner } = await api('/api/auth/me');
    if (owner) location.replace('/admin');
  } catch {
    /* stay on the form */
  }
})();

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  errorBox.classList.remove('show');
  button.disabled = true;
  button.textContent = 'Signing in…';

  try {
    await api('/api/auth/login', {
      method: 'POST',
      body: { email: email.value.trim(), password: password.value },
    });
    location.replace('/admin');
  } catch (error) {
    errorBox.textContent = error.message || 'Could not sign in.';
    errorBox.classList.add('show');
    button.disabled = false;
    button.textContent = 'Sign in';
    password.select();
    password.focus();
  }
});
