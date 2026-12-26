# 협동화 도안 제작기 (`coop.chubbyedu.com`)

이미지를 올리면 색칠 가능한 테두리선(윤곽선)만 깔끔하게 추출하고, 학급 인원수에 맞춰 A4 협동화 조각으로 분할·인쇄할 수 있는 **ChubbyEdu** 교실 도구입니다.

## 주요 기능

- **이미지 테두리선 자동 최적화 추출 (v5 듀얼 트랙 엔진)**
  - **선화·일러스트 / 무테 일러스트 / 실사 사진** 3가지 유형 자동 감지 및 최적화
  - 기존 테두리선이 있는 그림은 Gaussian Division(Color-Dodge) 방식으로 이중선·눈 뭉개짐 없이 단일선만 깔끔하게 추출하고, 어두운 머리카락·칠판 내부는 하얗게 비워 인쇄 토너를 절약
  - 무테 일러스트·실사 사진은 경계 보존 스무딩(Bilateral) + 다채널(명암+색상) 4방향 정밀 1px NMS + 연결 영역 잔잡티 제거 적용
  - 슬라이더 조작 없이 원클릭 프리셋(**자동 추천** · **단순하게(저학년)** · **섬세하게(고학년)**)과 **선 굵기(얇게/보통/굵게)**만으로 바로 완성 (세부 조정은 접힌 아코디언에 수납)
  - **지우개 / 펜 보정 브러시** 및 캔버스에서 가운데 `↔` 핸들을 직접 드래그하는 **원본 비교** 지원
- **학급 협동화 분할 및 A4 인쇄/다운로드**
  - 학급 인원수 프리셋(4명~36명) 및 자유 행×열 설정 (최대 12×12), 실제 완성 크기(cm) 자동 계산
  - 이미지 비율에 맞춘 A4 세로/가로 자동 추천, 좌표형(`A1`, `B3`)·순번형(`1번`, `2번`) 표기, 자르기 점선, 이어 붙이기 안내, 방향 표시(`▲ 위`), 학생 이름 칸, 교사용 전체 배치도 포함 인쇄/PDF 저장
  - 특정 조각 클릭 시 **단일 조각 재인쇄 / PNG 저장** 및 **전체 조각 ZIP 일괄 다운로드**
- **ChubbyEdu 통합 로그인 & 내 도안 보관함**
  - 비로그인 사용자도 도안 추출과 분할 인쇄·다운로드 가능
  - ChubbyEdu 통합 계정(`chubbyedu-accounts` SSO)으로 로그인하면 도안(원본 + 보정된 테두리선 + 분할 설정)을 Cloudflare D1에 저장·수정·불러오기·삭제 가능

## 기술 스택

- **Cloudflare Workers** + Static Assets (`public/`)
- **Cloudflare D1** (`coop-art`)
- **ChubbyEdu SSO** (`CHUBBY_AUTH` Service Binding → `chubbyedu-accounts` `AuthService` + `ChubbyHooks.deleteUser`)
- 순수 Vanilla HTML/CSS/JS + Canvas 2D 픽셀 처리 엔진 (외부 런타임 의존성 없음)

## 로컬 실행 및 배포

```bash
npm install
npm run db:init:local
npm run dev
```

프로덕션 배포:

```bash
npm run db:init:remote
npm run deploy
```
