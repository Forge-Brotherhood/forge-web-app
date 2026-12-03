/** The model behind Lumen's chat and the heartbeat. Set CHAT_MODEL to try another one. */
export const CHAT_MODEL = process.env.CHAT_MODEL || "gpt-5.5";

/** Whether a model takes prompt cache breakpoints (GPT-5.6 and later); earlier ones reject them. */
export const takesCacheBreakpoints = (model: string): boolean => {
  const version = /^gpt-(\d+)\.(\d+)/.exec(model);
  if (!version) return false;
  const [major, minor] = [Number(version[1]), Number(version[2])];
  return major > 5 || (major === 5 && minor >= 6);
};
