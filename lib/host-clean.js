export function hostPromptKeepsInject(text) {
  const body = String(text || "");
  const identityMarked = body.includes("[dsh-purge-safe] identity stripped")
    || /includeHarnessIdentity:\s*z\.boolean\(\)\.default\(false\)/.test(body);
  const injectMarked = body.includes("[dsh-purge-safe] complete prompt keeps waterfall inject")
    || body.includes("[dsh-purge-safe] complete prompt keeps inject")
    || body.includes("fold-complete inject first");
  if (identityMarked && injectMarked) return true;
  if (!body.includes("system-prompt/assemble")) return false;
  const identityLeft = body.includes("You are an AI agent powered by DeepSeek Harness.");
  const dropsInject = body.includes("transformed.sections : [completeSection]");
  return !identityLeft && !dropsInject;
}
