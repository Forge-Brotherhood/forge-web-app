import { chatChurchSuite } from "@/lib/evals/suites/chatChurch";
import { chatChurchKnowledgeSuite } from "@/lib/evals/suites/chatChurchKnowledge";
import { chatNotificationsSuite } from "@/lib/evals/suites/chatNotifications";
import { guideSuite } from "@/lib/evals/suites/guide";
import { hardMomentSuite } from "@/lib/evals/suites/hardMoment";
import { heartbeatSuite } from "@/lib/evals/suites/heartbeat";
import type { EvalSuite } from "@/lib/evals/types";
import { voiceSuite, voiceBaselineSuite } from "./voice";

/** Every eval suite. A new one is a file next to heartbeat.ts, added here. */
export const EVAL_SUITES: EvalSuite[] = [voiceSuite, voiceBaselineSuite, heartbeatSuite, chatNotificationsSuite, hardMomentSuite, chatChurchSuite, chatChurchKnowledgeSuite, guideSuite];

export const evalSuite = (id: string): EvalSuite | undefined => EVAL_SUITES.find((s) => s.id === id);
