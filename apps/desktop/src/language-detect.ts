// Language matching and a small local detector for translation.
//
// A book whose metadata names its language needs no translation into that
// same language. When the metadata has no usable language, the text itself
// tells us which language it is: first by its script, then by common words.
// The detector is deliberately careful and returns an empty string when the
// text is too short or too mixed to name a language.

import { validLanguage } from "./i18n.ts";

const LANGUAGE_NAMES: Record<string, string> = {
  english: "en",
  eng: "en",
  german: "de",
  deutsch: "de",
  deu: "de",
  ger: "de",
  french: "fr",
  francais: "fr",
  fra: "fr",
  fre: "fr",
  spanish: "es",
  espanol: "es",
  spa: "es",
  italian: "it",
  italiano: "it",
  ita: "it",
  portuguese: "pt",
  portugues: "pt",
  por: "pt",
  dutch: "nl",
  nederlands: "nl",
  nld: "nl",
  dut: "nl",
  polish: "pl",
  polski: "pl",
  pol: "pl",
  russian: "ru",
  russkiy: "ru",
  rus: "ru",
  ukrainian: "uk",
  ukrainska: "uk",
  ukr: "uk",
  turkish: "tr",
  turkce: "tr",
  tur: "tr",
  arabic: "ar",
  ara: "ar",
  hindi: "hi",
  hin: "hi",
  chinese: "zh-cn",
  chinesesimplified: "zh-cn",
  chinesetraditional: "zh-tw",
  zho: "zh-cn",
  chi: "zh-cn",
  japanese: "ja",
  jpn: "ja",
  korean: "ko",
  kor: "ko",
  englishunitedstates: "en",
};

const UNKNOWN_LANGUAGES = new Set(["", "und", "unknown", "mis", "mul", "zxx", "none", "null"]);

function plain(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/// Map a language tag such as `en-US`, `de_DE`, `zh-Hant`, `ger` or `unknown`
/// to a comparable form. An unknown or empty tag gives an empty string.
export function languageTag(value: string | null | undefined): string {
  const clean = (value ?? "").trim().replace(/_/g, "-").toLowerCase();
  if (!clean) {
    return "";
  }
  const normalized = plain(clean).replace(/[^a-z]/g, "");
  if (UNKNOWN_LANGUAGES.has(clean) || UNKNOWN_LANGUAGES.has(normalized)) {
    return "";
  }
  const named = LANGUAGE_NAMES[clean] ?? LANGUAGE_NAMES[plain(clean)] ?? LANGUAGE_NAMES[normalized];
  if (named) {
    return named;
  }
  if (/^zh(?:-|$)/.test(clean)) {
    return /-(?:hant|tw|hk|mo)(?:-|$)/.test(clean) ? "zh-tw" : "zh-cn";
  }
  const known = validLanguage(clean);
  if (known) {
    return known === "zh-Hans" ? "zh-cn" : known.toLowerCase();
  }
  const base = clean.split("-")[0] ?? "";
  if (UNKNOWN_LANGUAGES.has(base)) {
    return "";
  }
  return base;
}

/// True when two tags name the same language. Empty tags never match.
export function sameLanguage(first: string | null | undefined, second: string | null | undefined): boolean {
  const a = languageTag(first);
  const b = languageTag(second);
  return a !== "" && a === b;
}

// Common words of the Latin-script languages. Shared words have less weight
// than a word that only one language uses.
const STOPWORDS: Record<string, string> = {
  en: "a about above after again against all also am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers herself him himself his how i if in into is it its itself just me more most my myself no nor not now of off on once only or other our ours ourselves out over own same she should so some such than that the their theirs them themselves then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your yours yourself yourselves said one may might must shall",
  de: "aber alle allem allen aller alles als also am an andere anderem anderen anderer anderes anderm andern anders auch auf aus bei bin bis bist da damit dann das dass dein deine deinem deinen deiner deines dem den denn der des dessen dich die dies diese diesem diesen dieser dieses dir doch dort du durch ein eine einem einen einer eines einig einige einigem einigen einiger einiges einmal er es etwas euer eure eurem euren eurer eures fur gegen gewesen hab habe haben hat hatte hatten hier hin hinter ich ihm ihn ihnen ihr ihre ihrem ihren ihrer ihres im in indem ins ist jede jedem jeden jeder jedes jene jenem jenen jener jenes jetzt kann kein keine keinem keinen keiner keines konnen konnte machen man manche manchem manchen mancher manches mein meine meinem meinen meiner meines mich mir mit muss musste nach nicht nichts noch nun nur ob oder ohne sehr sein seine seinem seinen seiner seines selbst sich sie sind so solche solchem solchen solcher solches soll sollte sondern sonst uber um und uns unsere unserem unseren unserer unseres unter viel vom von vor wahrend war waren warst was weg weil weiter welche welchem welchen welcher welches wenn werde werden wie wieder will wir wird wirst wo wollen wollte wurde wurden zu zum zur zwar zwischen geht ihnen",
  fr: "au aux avec ce ces dans de des du elle elles en et eux il ils je la le les leur leurs lui ma mais me meme mes moi mon ne nos notre nous on ou par pas pour que qui sa se ses son sur ta te tes toi ton tu un une vos votre vous ete etre avait avaient avons avez ai as est sont etait etaient seront sera serait fait faire sous entre sans vers chez tout tous toute toutes aussi bien tres encore deja jamais toujours quand alors donc car si oui non plus moins autre autres comme comment pourquoi",
  es: "el la los las un una unos unas de del al a y e o u en que por para con sin sobre entre se su sus lo le les me te nos os mi mis tu tus nuestro nuestra nuestros nuestras este esta estos estas ese esa esos esas aquel aquella es son era eran fue fueron ser estar esta estan hay ha han habia tienen tiene muy mas pero sino porque cuando donde si tambien ya solo todo todos toda todas otro otra otros otras como quien quienes cual cuales ni nunca siempre ahora despues antes casi poco mucho mucha muchos muchas bien mal asi aqui alli",
  it: "il lo la i gli le un uno una di del dello della dei degli delle a al allo alla ai agli alle da dal dalla dai dagli dalle in nel nella nei negli nelle con su sul sulla sui sugli sulle per tra fra e ed o od ma se che chi cui non sono era erano fu furono essere avere hanno ho hai abbiamo avete come piu anche dopo prima quando dove perche questo questa questi queste quello quella quelli quelle molto molta molti molte poco pochi tutto tutti tutta tutte gia ancora sempre mai senza contro verso ogni altro altra altri altre stesso stessa stato stata",
  pt: "o a os as um uma uns umas de do da dos das em no na nos nas e que para por com sem sob sobre entre se su sua seus suas meu minha meus minhas teu tua teus tuas nosso nossa nossos nossas este esta estes estas esse essa esses essas aquele aquela aqueles aquelas isto isso aquilo nao sim mas mais menos muito muita muitos muitas pouco pouca ja ainda tambem quando onde porque como qual quais quem cujo cuja sao eram foi foram ser estar esta estao tem tinham tinha ha haviam havia fazer feito faz pode podem podia vai vao bem mal so todo toda todos todas outro outra outros outras mesmo mesma",
  nl: "de het een en van in is op te met voor niet zijn er die aan ook als om bij maar uit nog naar door over tot je ik hij zij ze wij we jullie u mijn jouw haar ons hun deze dit dat wat wie waar wanneer waarom hoe kan kunnen zal zullen moet moeten mag wil willen heeft hebben had hadden wordt worden werd werden was waren geweest ben bent heb geen wel meer meest zeer al toch dan omdat terwijl voordat nadat sinds tussen zonder tegen onder boven achter naast binnen buiten eigen ander andere anderen alles alle veel weinig iets niets iemand niemand men",
  pl: "i w na z do to ze sie nie jest jak co po od za przez dla przy o a ale lub czy ten ta te ci tamten tamta jego jej ich moj moja moje twoj twoja twoje nasz nasza nasze wasz wasza wasze byl byla bylo byli byly byc miec ma maja mial miala bedzie beda moze moga juz jeszcze tez tylko bardzo gdzie kiedy dlaczego ktory ktora ktore ktorych ktorym mozna trzeba takze jednak poniewaz jezeli gdy gdyby aby zeby albo badz",
  tr: "ve bir bu da de icin ile cok daha en gibi olan olarak var yok ama fakat ancak ne nasil neden nerede kim hangi ben sen o biz siz onlar benim senin onun bizim sizin onlarin mi mu me degil sonra once simdi burada orada her hic bazi tum butun kendi baska kadar gore ragmen cunku eger ise veya ya hem artik yine hep boyle soyle birçok bircok az cogu ilk son yeni buyuk kucuk",
  ru: "и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему теперь когда даже ну вдруг ли если уже или ни быть был него до вас нибудь опять уж вам ведь там потом себя ничего ей может они тут где есть надо ней для мы тебя их чем была сам чтоб без будто чего раз тоже себе под будет тогда кто этот того потому этого какой совсем ним здесь этом один почти мой тем чтобы нее сейчас были куда зачем всех никогда можно при наконец два об другой хоть после над больше тот через эти нас про всего них какая много разве три эту моя впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более всегда конечно всю между",
  uk: "і й та що це у в на не з як до за від для але або його її вони ми ви я ти він вона був була були буде дуже ще вже тільки також тому якщо коли де чому який яка яке які мене тебе нас вас їх свій своя своє свої цей ця ці той ті тут там тепер зараз тоді так ні ось може можна треба бути має мають мав мала мало багато добре погано більше менше зовсім майже знову часто рідко завжди ніколи разом окремо один одна одне одні два три перший останній новий старий великий малий добрий поганий україна український мова слово книга",
};

const LATIN_LANGUAGES = ["en", "de", "fr", "es", "it", "pt", "nl", "pl", "tr"];

const WORD_SETS = new Map<string, Set<string>>();
const WORD_WEIGHTS = new Map<string, number>();

function loadWords(): void {
  if (WORD_SETS.size > 0) {
    return;
  }
  const counts = new Map<string, number>();
  for (const [lang, list] of Object.entries(STOPWORDS)) {
    const words = new Set<string>();
    for (const raw of list.split(/\s+/)) {
      const word = plain(raw).trim();
      if (word) {
        words.add(word);
        counts.set(word, (counts.get(word) ?? 0) + 1);
      }
    }
    WORD_SETS.set(lang, words);
  }
  // A word shared by many languages tells us less than a unique word.
  for (const [word, count] of counts) {
    WORD_WEIGHTS.set(word, 1 / count);
  }
}

function wordsOf(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? []).map((word) => plain(word));
}

function scoreWords(words: readonly string[], lang: string): number {
  const set = WORD_SETS.get(lang);
  if (!set) {
    return 0;
  }
  let score = 0;
  for (const word of new Set(words)) {
    if (set.has(word)) {
      score += WORD_WEIGHTS.get(word) ?? 0;
    }
  }
  return score;
}

function scriptLanguage(text: string, letters: number): string {
  const count = (pattern: RegExp) => (text.match(pattern) ?? []).length;
  const arabic = count(/[\u0600-\u06FF]/g);
  const devanagari = count(/[\u0900-\u097F]/g);
  const hangul = count(/[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/g);
  const kana = count(/[\u3040-\u30FF]/g);
  const han = count(/[\u3400-\u9FFF]/g);
  const cyrillic = count(/[\u0400-\u04FF]/g);
  const enough = (n: number) => n >= Math.max(2, letters * 0.45);
  if (enough(arabic)) {
    return "ar";
  }
  if (enough(devanagari)) {
    return "hi";
  }
  if (enough(hangul)) {
    return "ko";
  }
  if (kana > 0 && kana + han >= Math.max(2, letters * 0.45)) {
    return "ja";
  }
  if (enough(han)) {
    return "zh-cn";
  }
  if (enough(cyrillic)) {
    const words = wordsOf(text);
    const uk = scoreWords(words, "uk");
    const ru = scoreWords(words, "ru");
    if (/[іїєґ]/i.test(text) || uk > ru) {
      return "uk";
    }
    return "ru";
  }
  return "";
}

/// Name the language of a text, or return an empty string when it is not clear.
export function detectTextLanguage(text: string): string {
  const clean = text.trim();
  if (!clean) {
    return "";
  }
  const letters = (clean.match(/\p{L}/gu) ?? []).length;
  if (letters === 0) {
    return "";
  }
  const script = scriptLanguage(clean, letters);
  if (script) {
    return script;
  }
  loadWords();
  const words = wordsOf(clean);
  if (words.length === 0) {
    return "";
  }
  const scores = LATIN_LANGUAGES.map((lang) => ({
    lang,
    score: scoreWords(words, lang),
  })).sort((first, second) => second.score - first.score);

  // A few letters in one alphabet are a strong hint even for a short line.
  const bonus: Array<[string, RegExp]> = [
    ["de", /[äöüß]/i],
    ["fr", /[œæ]/i],
    ["es", /[ñ¿¡]/i],
    ["pt", /[ãõ]/i],
    ["pl", /[ąćęłńśźż]/i],
    ["tr", /[ğış]/i],
  ];
  for (const [lang, pattern] of bonus) {
    if (pattern.test(clean)) {
      const row = scores.find((item) => item.lang === lang);
      if (row) {
        row.score += 0.75;
      }
    }
  }
  scores.sort((first, second) => second.score - first.score);
  const top = scores[0];
  const next = scores[1];
  if (!top || top.score < 1.25) {
    return "";
  }
  if (next && top.score - next.score < 0.75 && top.score < next.score * 1.4) {
    return "";
  }
  return top.lang;
}
