import type {Evidence} from "./contracts.ts";
import type {NativeNoticeStage} from "./native-notice-proof.ts";

export type UnifiedKind="library-hours"|"academic-stage"|"campus-program";
export type UnifiedSlot={
  id:string;
  kind:"weekday-hours"|"stage-date"|"eligibility"|"participant-count"|"team-count"|"deadline"|"venue"|"event-date"|"attendance-rule"|"application-mode";
  label:string;
  target?:string;
};
export type UnifiedPlan={
  question:string;
  checkedAt:string;
  scope:{
    kind:UnifiedKind;
    authority:string;
    origin:string;
    boardIds:readonly number[];
    year:string;
    semester?:string;
    phase?:string;
    name?:string;
  };
  slots:readonly UnifiedSlot[];
  query:string;
  keyword:string;
};
export type UnifiedProof={slotId:string;value:string;evidence:Evidence};
export type UnifiedTrace={
  mode:"pilot"; route:UnifiedKind; listed:number; opened:number; accepted:number; citedSlots:number; missing:number;
  retried:boolean; listRequests:number; detailRequests:number;
  nativeFailures?:Partial<Record<NativeNoticeStage,number>>;
};

// These are hard transport/start bounds, not advisory UI metrics. Counters
// and identities are shared by both passes and never contain user query text.
export type UnifiedBudget={
  maxLists:number; maxDetails:number; listRequests:number; detailRequests:number;
  listed:Set<string>; opened:Set<string>; attempted:Set<string>; possibleRevision:boolean;
  nativeFailures?:Partial<Record<NativeNoticeStage,number>>;
};

export function unifiedPilotEnabled(env:Partial<Pick<NodeJS.ProcessEnv,"NEO_UNIFIED_PILOT">>=process.env){
  return env.NEO_UNIFIED_PILOT==="1";
}
