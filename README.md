# Migadu OneTouch

Migadu API 키로 이메일 인박스를 한 번에 만들고 지우는 단일 사용자용 셀프 호스팅 웹앱입니다.

- 첫 접속 시 앱 비밀번호 설정, 이후 로그인
- **생성 화면**(메인): 랜덤/직접 주소, 도메인 드롭다운, 인박스 방식 선택
  - **별도 인박스**: 독립 메일박스 생성. 비밀번호 직접 설정 또는 초대 이메일
  - **주 메일로 라우팅**: Migadu 별칭(alias)을 만들어 기존 인박스로 전달. Migadu 제한으로 같은 도메인의 인박스만 대상으로 고를 수 있습니다
- **관리 화면**(오른쪽으로 슬라이드 / 탭): 도메인별 그룹(인박스 + 라우팅 주소), 검색, 도메인 필터, 인박스는 2단계 확인 후 삭제 / 라우팅 주소는 1단계 확인 후 삭제
- 앱을 열 때 자동으로, 또는 ↻ 버튼으로 Migadu와 동기화. 생성·삭제 직전에도 서버가 항상 다시 동기화한 뒤 실행합니다
- 설정(우측 상단 ⚙): API 키·관리자 이메일·엔드포인트, 연결 테스트, 도메인 수동 추가, 생성 기본값, 언어(한/영), 로그인 유지 시간, 비밀번호 변경, 로그아웃, 앱 초기화
- 모바일 UI (스와이프, 하단 시트), 라이트/다크 자동

## 실행 (LXC + Docker)

```bash
git clone <this repo> migadu-onetouch && cd migadu-onetouch
docker compose up -d --build
```

컨테이너는 `127.0.0.1:8080`에만 바인딩됩니다. LXC에 설치된 cloudflared의 ingress를 `http://localhost:8080`으로 지정하세요.

```yaml
# /etc/cloudflared/config.yml 예시
ingress:
  - hostname: mail.example.com
    service: http://localhost:8080
  - service: http_status:404
```

데이터(비밀번호 해시, API 키, 설정)는 `onetouch-data` 볼륨의 `/data/config.json`에 저장됩니다(파일 권한 600).

### 환경 변수

| 변수 | 설명 |
| --- | --- |
| `PORT` | 기본 `8080` |
| `DATA_DIR` | 기본 `/data` |
| `SETUP_TOKEN` | 설정하면 최초 비밀번호 설정 화면에서 이 토큰을 요구합니다. 터널을 연 뒤 다른 사람이 먼저 설정하는 것을 막고 싶을 때 사용 |
| `RESET_PASSWORD` | `1`로 두고 한 번 재시작하면 앱 비밀번호만 지워집니다(API 키 등은 유지). 복구 후 반드시 제거 |

## Migadu 설정

1. Migadu 관리 화면 → *My Account → API Keys*에서 키를 발급합니다.
2. 앱 설정에 **관리자 이메일**(Migadu 로그인 이메일)과 **API 키**를 입력하고 *연결 테스트* → *저장*.
3. 도메인은 `GET /domains`로 자동 조회합니다. 조회가 안 되거나 빠진 도메인은 설정의 *도메인*에서 직접 추가하세요.

## 보안 메모

- 비밀번호는 scrypt로 해시, 세션은 HMAC 서명 쿠키(HttpOnly, SameSite=Strict, HTTPS일 때 Secure)
- 로그인 5회 실패 시 IP별 잠금(점점 길어짐, `CF-Connecting-IP` 사용)
- 비밀번호 변경 시 다른 기기 세션은 모두 무효화
- API 키는 브라우저로 다시 내려보내지 않으며 끝 4자리만 표시
- 상태를 바꾸는 요청은 커스텀 헤더를 요구(CSRF 방지), 엄격한 CSP

Cloudflare Access를 앞단에 두면 한 겹 더 보호할 수 있습니다.

## 로컬 개발

```bash
npm install
node dev/mock-migadu.js   # 가짜 Migadu API (:8081)
npm start                 # 앱 (:8080, 데이터는 ./data)
```

설정에서 엔드포인트를 `http://localhost:8081/v1`로, 이메일/키는 아무 값이나 넣으면 됩니다.
