/** Asks our server. Some answers come in lines: first the steps, as they happen, for `onStep`. */
export async function api(method, path, body, onStep) {
  try {
    const response = await fetch(path, { method, body });
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(text);
      const lines = (text + value).split("\n");
      text = lines.pop();
      for (const line of lines) onStep(JSON.parse(line).step);
    }
  } catch {
    return { error: "Can't reach the server. Check your connection and try again." };
  }
}
