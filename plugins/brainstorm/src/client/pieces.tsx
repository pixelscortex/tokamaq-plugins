import { For } from "solid-js";
import type { Card } from "../shared/types";

export function Pieces(props:{pieces:NonNullable<Card["pieces"]>}) {
  return <For each={props.pieces}>{piece=>{
    const lines=piece.text.split("\n");
    switch(piece.kind){
      case "tags":return <div class="bs-tags"><For each={piece.text.split(/[,\n]/)}>{tag=><span>{tag.trim()}</span>}</For></div>;
      case "facts":return <dl class="bs-facts"><For each={lines}>{line=>{
        const [key,...value]=line.split(":");
        return <><dt>{key}</dt><dd>{value.join(":").trim()}</dd></>;
      }}</For></dl>;
      case "checklist":return <ul class="bs-list"><For each={lines}>{line=>{
        const done=/^(?:- )?\[x\]/i.test(line);
        return <li data-done={done?"true":undefined}>
          <span class="bs-check" role="img" aria-label={done?"Done":"To do"}>
            {done&&<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2.5 6.2L5 8.7L9.5 3.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>}
          </span>
          <span>{line.replace(/^(?:- )?\[[x ]\]\s*/i,"")}</span>
        </li>;
      }}</For></ul>;
      case "colours":return <div class="bs-swatches"><For each={piece.text.split(/[,\s]+/).filter(c=>/^#[\da-f]{6}$/i.test(c))}>{colour=><div title={colour} style={{background:colour}}/>}</For></div>;
      case "code":return <pre>{piece.text}</pre>;
      case "quote":return <blockquote>“{piece.text}”</blockquote>;
      case "link":{
        try {
          const url=new URL(piece.text);
          if (url.protocol==="https:"||url.protocol==="http:")return <a class="bs-source" href={url.href} target="_blank" rel="noopener noreferrer" onPointerDown={e=>e.stopPropagation()}><span aria-hidden="true">{url.hostname.replace(/^www\./,"")[0]}</span>{url.hostname.replace(/^www\./,"")}</a>;
        }catch{}
      }
    }
    return <div class="bs-text">{piece.text}</div>
  }}</For>
}
