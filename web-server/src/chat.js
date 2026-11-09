import pg from 'pg';
import { readFileSync } from 'node:fs';

const jdbcUrl = process.env.DATABASE_URL || '';
const connectionString = jdbcUrl.startsWith('jdbc:') ? jdbcUrl.slice(5) : jdbcUrl;
const parsed = connectionString ? new URL(connectionString) : null;
const pool = parsed && process.env.DATABASE_USER && process.env.DATABASE_PASSWORD
  ? new pg.Pool({
      host: parsed.hostname, port: Number(parsed.port || 5432), database: parsed.pathname.slice(1),
      user: process.env.DATABASE_USER, password: process.env.DATABASE_PASSWORD,
      ssl: { ca: readFileSync(new URL('../certs/supabase-root-2021.crt', import.meta.url)),
        rejectUnauthorized: true }, max: 5
    }) : null;

function database() {
  if (!pool) throw new Error('Chat database is not configured');
  return pool;
}

export async function openRoom(productId, buyerId) {
  const client = await database().connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock($1)', [productId]);
    const product = await client.query('select id,seller_id,sale_type,status from public.products where id=$1', [productId]);
    if (!product.rowCount || product.rows[0].sale_type !== 'FIXED_PRICE' || product.rows[0].status !== 'OPEN')
      throw new Error('채팅할 수 없는 상품입니다.');
    const sellerId = product.rows[0].seller_id;
    if (sellerId === buyerId) throw new Error('내 상품에는 채팅을 시작할 수 없습니다.');
    const existing = await client.query(`select r.id from public.chat_rooms r
      join public.chat_room_members m on m.room_id=r.id and m.user_id=$2
      where r.product_id=$1 and r.room_type='PRODUCT_INQUIRY' limit 1`, [productId, buyerId]);
    let roomId = existing.rows[0]?.id;
    if (!roomId) {
      const created = await client.query(`insert into public.chat_rooms(product_id,room_type)
        values($1,'PRODUCT_INQUIRY') returning id`, [productId]);
      roomId = created.rows[0].id;
      await client.query(`insert into public.chat_room_members(room_id,user_id) values($1,$2),($1,$3)`,
        [roomId, sellerId, buyerId]);
    }
    await client.query('commit');
    return { roomId, sellerId };
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally { client.release(); }
}

export async function listRooms(userId) {
  const result = await database().query(`select r.id,r.product_id,r.room_type,p.title,p.price,p.image_path,
    other.user_id as other_id,coalesce(profile.nickname,'사용자') as other_name,
    last.content as last_message,last.created_at as last_time
    from public.chat_room_members mine
    join public.chat_rooms r on r.id=mine.room_id
    join public.products p on p.id=r.product_id
    join public.chat_room_members other on other.room_id=r.id and other.user_id<>$1
    left join public.profiles profile on profile.id=other.user_id
    left join lateral (select content,created_at from public.messages
      where room_id=r.id order by id desc limit 1) last on true
    where mine.user_id=$1 order by coalesce(last.created_at,r.created_at) desc`, [userId]);
  return result.rows;
}

export async function roomMessages(roomId, userId) {
  const membership = await database().query(`select 1 from public.chat_room_members where room_id=$1 and user_id=$2`, [roomId,userId]);
  if (!membership.rowCount) return null;
  const result = await database().query(`select id,sender_id,content,created_at from public.messages
    where room_id=$1 order by id asc limit 200`, [roomId]);
  return result.rows;
}

export async function sendMessage(roomId, userId, content) {
  const result = await database().query(`insert into public.messages(room_id,sender_id,content)
    select $1,$2,$3 where exists
      (select 1 from public.chat_room_members where room_id=$1 and user_id=$2)
    returning id,room_id,sender_id,content,created_at`, [roomId,userId,content]);
  if (!result.rowCount) return null;
  const members = await database().query('select user_id from public.chat_room_members where room_id=$1', [roomId]);
  return { message: result.rows[0], memberIds: members.rows.map(row => row.user_id) };
}
