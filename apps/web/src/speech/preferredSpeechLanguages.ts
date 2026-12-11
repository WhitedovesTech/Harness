export function preferredSpeechLanguages() {
  return navigator.languages.map((tag) => tag.toLowerCase().split(/[-_]/)[0]!);
}
