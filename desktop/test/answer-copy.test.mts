import assert from "node:assert/strict";
import test from "node:test";
import type { Claim } from "../src/contracts.ts";
import { claimCopy, emptyMessage, groupMissing, labels, notFound, presentNotes, scheduleCopy } from "../src/renderer/answer-copy.ts";

const missing: Claim = { id: "1", label: "신청 대상", claim: "누구나 신청 가능한가요?", status: "unknown",
  reason: "공개 원문에서 확인하지 못했어요.", evidence: [] };

test("결과가 없을 때 일반 안내만 묶고 서로 다른 근거와 날짜 단서는 보존한다", () => {
  assert.equal(groupMissing([missing, { ...missing, label: "마감일" }]), true);
  assert.equal(groupMissing([missing, { ...missing, status: "conflict" }]), false);
  assert.equal(groupMissing([{ ...missing, reason: "마감 시각은 확인할 수 없어요." }]), false);
  assert.equal(claimCopy(missing), notFound);
  assert.notEqual(labels.unknown, labels.conflict);
  assert.match(emptyMessage([], [missing]).help, /링크/);
  const term = { ...missing, reason: "해당 학기의 공식 공지를 확보하지 못해 확인 결과를 확정하지 못했어요." };
  assert.equal(groupMissing([term]), true);
  assert.match(emptyMessage([], [term]).title, /해당 학기/);
});

test("자료 없음, 원문 대조 실패, 비공개 정보, 서비스 오류를 구별한다", () => {
  assert.equal(emptyMessage([]).title, notFound);
  assert.match(emptyMessage(["공식 자료에서 인용으로 확인된 답변을 만들지 못했어요."]).title, /뒷받침/);
  const privateNote = "개인 평점은 이 앱에서 확인할 수 없어요. 학생포털에 로그인해 주세요.";
  assert.match(emptyMessage([privateNote]).title, /본인 계정/);
  for (const note of ["Gemini 사용 한도에 도달했어요.", "Gemini가 일시적으로 응답하지 않아요.", "Tavily에 연결할 수 없어요."]) {
    const message = emptyMessage([note]);
    assert.notEqual(message.title, notFound);
    assert.equal(message.help, note);
    assert.deepEqual(presentNotes([note], message).limits, []);
  }
});

test("기존 기록의 누락 항목과 예시 안내는 원래 데이터를 바꾸지 않고 노출한다", () => {
  const notes = ["요청한 값을 대조하지 못해 보류했어요. 동계 운영시간", "샘플 자료와 모의 API 응답으로 조사했어요.", "게시판 3곳"];
  const { intro, limits, details } = presentNotes(notes);
  assert.match(limits[0], /동계 운영시간/);
  assert.doesNotMatch(limits.join(""), /보류/);
  assert.match(notes[0], /보류/);
  assert.match(intro[0], /예시/);
  assert.deepEqual(details, ["게시판 3곳"]);
});

test("제공 자료와 자동 인식, 상대 날짜를 공식 확인으로 표시하지 않는다", () => {
  const user: Claim = { ...missing, evidence: [{ kind: "user", title: "카톡", quote: "내일 마감" }] };
  assert.equal(groupMissing([user]), false);
  assert.match(claimCopy(user), /보내주신 자료/);
  assert.match(claimCopy({ ...user, reason: "원래 게시일을 알아야 날짜를 확인할 수 있어요." }), /처음 올라온 날짜/);
  assert.match(claimCopy({ ...missing, reason: "자동 인식한 문구에서 답변을 확정하지 못했어요." }), /원본/);
});

test("신청 공지를 못 찾은 경우와 기간만 모르는 경우를 구분하고 중복 문구를 제거한다", () => {
  const schedule = { status: "공식 공지 확인 필요", evidence: [] };
  assert.match(scheduleCopy(schedule), /공지를 찾을 수 없어요/);
  assert.match(scheduleCopy({ ...schedule, status: "신청 기간 확인 필요" }), /신청 기간을 확인할 수 없어요/);
  assert.deepEqual(presentNotes(["해당 학기의 공식 신청 기간을 확정하지 못했어요."], undefined, schedule).limits, []);
  assert.equal(scheduleCopy({ ...schedule, status: "접수 기간" }), "접수 중");
});
