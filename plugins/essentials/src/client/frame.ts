// The shell allows only this fixed loader by hash. The document never inherits the app origin.
export const loader = `(async()=>{if(window.origin!=="null"||location.href!=="about:srcdoc"||"__TAURI_INTERNALS__" in window)return;for(const node of document.querySelectorAll("script[type='application/x-preview']")){const script=document.createElement("script");const url=URL.createObjectURL(new Blob([node.textContent],{type:"text/javascript"}));script.src=url;await new Promise(done=>{script.onload=script.onerror=done;node.replaceWith(script)});URL.revokeObjectURL(url)}})()`;

export function frameDocument(source: string, run: boolean) {
  const doc = new DOMParser().parseFromString(source, "text/html");
  doc.querySelectorAll("meta[http-equiv],base,iframe,object,embed,link").forEach((n) => n.remove());
  for (const node of doc.querySelectorAll("script")) {
    if (run && !node.src && (!node.type || /^(text|application)\/javascript$/.test(node.type)))
      node.type = "application/x-preview";
    else node.remove();
  }
  const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; script-src " +
    (run ? "'sha256-FK7gBD9buJJJoGhG1tCluy/wePHmKsaECE80VcHbNM8=' blob:" : "'none'");
  const meta = doc.createElement("meta");
  meta.httpEquiv = "Content-Security-Policy";
  meta.content = policy;
  doc.head.prepend(meta);
  if (run) {
    const script = doc.createElement("script");
    script.textContent = loader;
    doc.body.append(script);
  }
  return "<!doctype html>" + doc.documentElement.outerHTML;
}
