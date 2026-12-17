// 여러 API가 함께 쓰는 것: Supabase 연결, 로그인 확인, 요청 값 읽기, Java 거절 이유를 한글로 바꾸기
import './env.js';
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { requestAuctionServer } from './auction-client.js';

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;
const isSupabaseConfigured = Boolean(supabaseUrl && supabaseKey && !supabaseKey.startsWith('PASTE_'));

export function createPublicClient() {
  return createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

// 로그인한 사용자 권한으로 Supabase를 쓰는 클라이언트 (DB 보안 규칙이 그 사용자 기준으로 적용된다)
export function createUserClient(token) {
  return createClient(supabaseUrl, supabaseKey, {
    global: { headers: { Authorization: 'Bearer ' + token } },
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

export const supabase = isSupabaseConfigured ? createPublicClient() : null;
export const productImagesBucket = 'product-images';
export const MAX_PRICE = 10000000000;
export const UNAVAILABLE = '경매 서버에 연결할 수 없습니다.';
export const NOT_CONFIGURED = '서버 설정이 끝나지 않았어요. (.env의 Supabase 값을 확인해 주세요)';

// async 라우트에서 생긴 예상 못 한 오류를 맨 아래 오류 처리기로 넘긴다.
// (이렇게 안 하면 오류 하나로 서버 전체가 꺼질 수 있다.)
export function safe(handler) {
  return function (request, response, next) {
    handler(request, response, next).catch(next);
  };
}

export const authCookie = 'eclipse_access';

export function cookieOptions() {
  return {
    httpOnly: true, // 자바스크립트로 쿠키를 읽을 수 없게 (토큰 도난 방지)
    sameSite: 'strict', // 다른 사이트에서 보낸 요청에는 쿠키를 안 붙임
    secure: process.env.NODE_ENV === 'production',
    path: '/api'
  };
}

export function setAuthCookie(response, session) {
  const options = cookieOptions();
  options.maxAge = session.expires_in * 1000;
  response.cookie(authCookie, session.access_token, options);
}

export function nicknameOf(user) {
  if (!user.user_metadata) {
    return undefined;
  }
  return user.user_metadata.nickname;
}

export function account(user) {
  return { id: user.id, email: user.email, nickname: nicknameOf(user) };
}

export function readAccessToken(request) {
  const cookie = request.headers.cookie;
  if (!cookie) {
    return null;
  }
  const found = cookie.match(/(?:^|;\s*)eclipse_access=([\w.-]+)/);
  if (!found) {
    return null;
  }
  return found[1];
}

export function bodyOf(request) {
  if (request.body) {
    return request.body;
  }
  return {};
}

export function textField(request, name) {
  const value = bodyOf(request)[name];
  if (!value) {
    return '';
  }
  return String(value);
}

export function positiveId(value) {
  const id = Number(value);
  if (Number.isSafeInteger(id) && id > 0) {
    return id;
  }
  return null;
}

export function orNull(value) {
  if (value === undefined || value === null) {
    return null;
  }
  return value;
}

export function copyWithout(object, removedKey) {
  const copy = {};
  for (const key of Object.keys(object)) {
    if (key !== removedKey) {
      copy[key] = object[key];
    }
  }
  return copy;
}

export function uniqueList(values) {
  const list = [];
  for (const value of values) {
    if (!list.includes(value)) {
      list.push(value);
    }
  }
  return list;
}

// 로그인 토큰 확인 결과를 1분 동안 기억해서 요청마다 Supabase에 묻지 않게 한다.
export const verifiedUsers = new Map();
const VERIFIED_USER_MS = 60000;

async function userFromToken(token) {
  const cached = verifiedUsers.get(token);
  if (cached && cached.expires > Date.now()) {
    return cached.user;
  }
  verifiedUsers.delete(token);
  const { data, error } = await createPublicClient().auth.getUser(token);
  if (error || !data.user) {
    return null;
  }
  if (verifiedUsers.size > 500) {
    verifiedUsers.clear();
  }
  verifiedUsers.set(token, { user: data.user, expires: Date.now() + VERIFIED_USER_MS });
  return data.user;
}

// 로그인한 사용자 찾기. 로그인이 안 되어 있으면 401을 보내고 null을 돌려준다.
export async function signedInUser(request, response) {
  const token = readAccessToken(request);
  if (!token || !supabase) {
    response.status(401).json({ error: '로그인이 필요합니다.' });
    return null;
  }
  const user = await userFromToken(token);
  if (!user) {
    response.status(401).json({ error: '다시 로그인해 주세요.' });
    return null;
  }
  return user;
}

// 로그인을 안 해도 되는 화면용 (로그인했으면 사용자, 아니면 null)
export async function optionalUser(request) {
  const token = readAccessToken(request);
  if (!token || !supabase) {
    return null;
  }
  try {
    return await userFromToken(token);
  } catch (error) {
    return null;
  }
}

// Java가 보낸 영어 거절 이유를 화면에 보여 줄 한글 문장으로 바꿔 보낸다.
export function sendFailure(response, messages, result, fallback) {
  const known = messages[result.message];
  if (known) {
    return response.status(409).json({ error: known });
  }
  return response.status(503).json({ error: fallback });
}

export function imageUrl(path) {
  if (!path) {
    return null;
  }
  return supabase.storage.from(productImagesBucket).getPublicUrl(path).data.publicUrl;
}

export function withImageUrl(product) {
  const copy = Object.assign({}, product);
  copy.image_url = imageUrl(product.image_path);
  return copy;
}

export const tradeMessages = {
  'Not the buyer': '구매자만 할 수 있어요.',
  'Already completed': '이미 거래 완료된 거래예요.',
  'Address before payment': '결제한 뒤에 배송지를 입력할 수 있어요.',
  'Invalid address': '받는 분, 연락처, 우편번호, 주소를 다시 확인해 주세요.',
  'Trade closed': '이미 끝난 거래라 배송지를 바꿀 수 없어요.',
  'No address': '배송지를 저장한 뒤에 거래 완료를 누를 수 있어요.',
  'Not paid': '낙찰 상품은 결제한 뒤에 거래 완료를 누를 수 있어요.',
  'Not completed': '거래 완료를 누른 뒤에 후기를 쓸 수 있어요.',
  'Already reviewed': '이미 후기를 남겼어요.',
  'Not your product': '내 상품만 판매 확정할 수 있어요.',
  'Product closed': '이미 판매가 끝난 상품이에요.',
  'Auctions sell by bidding': '경매 상품은 입찰로 판매돼요.',
  'No trade': '아직 거래가 없어요.',
  'Invalid rating': '별점을 1~5개로 골라 주세요.',
  'Review too long': '후기는 500자까지 쓸 수 있어요.',
  'Not a room member': '이 채팅방의 참여자가 아니에요.'
};

function pickFields(result, names) {
  const picked = {};
  for (const name of names) {
    picked[name] = result[name];
  }
  return picked;
}

// 거래 관련 요청을 Java에 보내고, 성공이면 필요한 값만 골라 브라우저에 돌려준다.
export async function tradeCommand(response, command, okType, fields) {
  command.requestId = randomUUID();
  try {
    const result = await requestAuctionServer(command);
    if (result.type !== okType) {
      return sendFailure(response, tradeMessages, result, '처리하지 못했어요. 다시 시도해 주세요.');
    }
    return response.json(pickFields(result, fields));
  } catch (error) {
    return response.status(503).json({ error: UNAVAILABLE });
  }
}
