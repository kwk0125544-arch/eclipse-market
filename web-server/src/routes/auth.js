// 계정 API: 회원가입, 로그인, 로그아웃, 내 정보, 알림
import express from 'express';
import {
  NOT_CONFIGURED, account, authCookie, cookieOptions, createPublicClient, readAccessToken, safe,
  setAuthCookie, signedInUser, supabase, textField, tradeCommand, verifiedUsers
} from '../common.js';

const router = express.Router();

router.get('/api/notifications', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  return tradeCommand(response, { type: 'NOTIFICATIONS', userId: user.id }, 'NOTIFICATIONS', ['items', 'unread']);
}));

router.post('/api/notifications/read', safe(async (request, response) => {
  const user = await signedInUser(request, response);
  if (!user) return;
  return tradeCommand(response, { type: 'NOTIFICATIONS_READ', userId: user.id }, 'NOTIFICATIONS_READ', []);
}));

router.post('/api/auth/signup', safe(async (request, response) => {
  if (!supabase) {
    return response.status(503).json({ error: NOT_CONFIGURED });
  }

  const email = textField(request, 'email').trim().toLowerCase();
  const password = textField(request, 'password');
  const nickname = textField(request, 'nickname').trim();
  if (!email || password.length < 8 || nickname.length < 2 || nickname.length > 40) {
    return response.status(400).json({
      error: '이메일, 8자 이상의 비밀번호, 2~40자의 닉네임을 입력해 주세요.'
    });
  }

  const { data, error } = await createPublicClient().auth.signUp({
    email: email,
    password: password,
    options: { data: { nickname: nickname } }
  });
  if (error) {
    console.warn('Sign up failed:', error.code, error.message);
    if (error.code === 'user_already_exists') {
      return response.status(400).json({ error: '이미 가입한 이메일이에요.' });
    }
    return response.status(400).json({ error: '회원가입을 하지 못했어요. 입력한 내용을 다시 확인해 주세요.' });
  }

  if (data.session) {
    setAuthCookie(response, data.session);
    return response.status(201).json({ user: account(data.session.user), emailConfirmationRequired: false });
  }
  return response.status(201).json({ user: null, emailConfirmationRequired: true });
}));

// 로그인에 성공하면 토큰을 httpOnly 쿠키에 담는다.
router.post('/api/auth/login', safe(async (request, response) => {
  if (!supabase) {
    return response.status(503).json({ error: NOT_CONFIGURED });
  }

  const email = textField(request, 'email').trim().toLowerCase();
  const password = textField(request, 'password');
  if (!email || !password) {
    return response.status(400).json({ error: '이메일과 비밀번호를 입력해 주세요.' });
  }

  const { data, error } = await createPublicClient().auth.signInWithPassword({ email: email, password: password });
  if (error) {
    if (error.code === 'email_not_confirmed') {
      return response.status(401).json({ error: '가입 확인 이메일에서 인증을 완료해 주세요.' });
    }
    return response.status(401).json({ error: '이메일 또는 비밀번호를 확인해 주세요.' });
  }

  setAuthCookie(response, data.session);
  return response.json({ user: account(data.user) });
}));

router.get('/api/auth/me', safe(async (request, response) => {
  const token = readAccessToken(request);
  if (!token) {
    return response.json({ user: null });
  }
  if (!supabase) {
    return response.sendStatus(503);
  }

  const { data, error } = await createPublicClient().auth.getUser(token);
  if (error || !data.user) {
    if (error && error.status !== 400 && error.status !== 401 && error.status !== 403) {
      return response.sendStatus(503);
    }
    response.clearCookie(authCookie, cookieOptions());
    return response.json({ user: null });
  }
  return response.json({ user: account(data.user) });
}));

router.post('/api/auth/logout', (request, response) => {
  const token = readAccessToken(request);
  if (token) {
    verifiedUsers.delete(token);
  }
  response.clearCookie(authCookie, cookieOptions());
  response.sendStatus(204);
});

export default router;
