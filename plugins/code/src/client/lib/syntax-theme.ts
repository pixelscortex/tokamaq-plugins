import githubLight from "@lumis-sh/themes/github_light";
import nightfly from "@lumis-sh/themes/nightfly";

export const themes = [nightfly, githubLight];
export const scopes = new Set(themes.flatMap(theme => Object.keys(theme.highlights)));

export function syntaxKey(scope: string) {
  return scope.replaceAll(".", "-");
}
