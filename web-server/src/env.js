import { config } from 'dotenv';
import { fileURLToPath } from 'node:url';

// .env에서 설정 읽기 (비밀 값이라 코드에 직접 쓰지 않는다)
// 다른 파일이 process.env를 읽기 전에 먼저 불러와야 해서 따로 떼어 두었다.
config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });
