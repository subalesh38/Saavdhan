import { describe, expect, it } from "vitest";
import { DEFAULT_VOICE_SETTINGS, LEXICON_FILES, Lexicon, normalize, resolveIntent, type Intent, type StepIntent } from "../src/index.js";

const lex = new Lexicon(DEFAULT_VOICE_SETTINGS);
const DECISION: StepIntent[] = ["REJECT", "STOP_ALL", "TALK", "APPROVE"];
const YESNO: StepIntent[] = ["YES", "NO"];
const decide = (text: string) => resolveIntent(lex.matchIntents(text).intents, DECISION);
const yesNo = (text: string) => resolveIntent(lex.matchIntents(text).intents, YESNO);

describe("normalisation", () => {
  it("handles nukta, chandrabindu/anusvara, zero-width, punctuation and case", () => {
    expect(normalize("ज़रूर")).toBe(normalize("जरूर"));
    expect(normalize("हाँ")).toBe(normalize("हां"));
    expect(normalize("मंज़ूर!")).toBe("मंजूर");
    expect(normalize("Ha​an,  ROKO.")).toBe("haan roko");
    expect(normalize("Don't send")).toBe("dont send");
  });
});

describe("every lexicon file", () => {
  it("has the review header and all intents and scam categories", () => {
    for (const [lang, f] of Object.entries(LEXICON_FILES)) {
      expect(f._comment, lang).toBe("Generated; requires native-speaker review before production.");
      for (const i of ["YES", "NO", "APPROVE", "REJECT", "TALK", "STOP_ALL", "REPEAT", "NEGATION"] as Intent[]) {
        expect(f.intents[i].length, `${lang} ${i}`).toBeGreaterThan(0);
      }
      expect(f.scamSignals.INVESTMENT.length).toBeGreaterThan(5);
      expect(f.scamSignals.IMPERSONATION.length).toBeGreaterThan(3);
    }
  });
});

describe("Hindi", () => {
  it("seeds", () => {
    expect(decide("roko")).toBe("REJECT");
    expect(decide("rok do")).toBe("REJECT");
    expect(decide("mat bhejo")).toBe("REJECT");
    expect(decide("manjoor")).toBe("APPROVE");
    expect(decide("मंज़ूर")).toBe("APPROVE");
    expect(decide("bhejo")).toBe("APPROVE");
    expect(decide("baat karao")).toBe("TALK");
    expect(decide("बात कराओ")).toBe("TALK");
    expect(decide("band karo")).toBe("STOP_ALL");
    expect(yesNo("haan")).toBe("YES");
    expect(yesNo("हाँ")).toBe("YES");
    expect(yesNo("nahi")).toBe("NO");
  });
  it("negation turns approve into reject; reject beats yes", () => {
    expect(decide("manjoor nahi")).toBe("REJECT");
    expect(decide("haan haan, isko roko")).toBe("REJECT");
    expect(decide("bhejo mat")).toBe("REJECT");
    expect(yesNo("haan nahi")).toBe("NO");
  });
  it("detects scam words", () => {
    expect(lex.matchScam("व्हाट्सएप ग्रुप में ट्रेडिंग टिप्स").scamLikely).toBe(true);
    expect(lex.matchScam("पुलिस का फोन आया").scamLikely).toBe(true);
    expect(lex.matchScam("बेटे की फीस").scamLikely).toBe(false);
  });
});

describe("Marathi", () => {
  it("seeds", () => {
    expect(decide("thamba")).toBe("REJECT");
    expect(decide("nako")).toBe("REJECT");
    expect(decide("pathva")).toBe("APPROVE");
    expect(decide("पाठवा")).toBe("APPROVE");
    expect(decide("bolu dya")).toBe("TALK");
    expect(decide("band kara")).toBe("STOP_ALL");
    expect(decide("सगळं बंद करा")).toBe("STOP_ALL");
    expect(yesNo("ho")).toBe("YES");
    expect(yesNo("होय")).toBe("YES");
    expect(yesNo("naahi")).toBe("NO");
  });
  it("Marathi/English mix is scam-likely", () => {
    const m = lex.matchScam("ग्रुप मध्ये trading tips मिळतात");
    expect(m.scamLikely).toBe(true);
    expect(m.categories.has("INVESTMENT")).toBe(true);
    expect(m.words).toEqual(expect.arrayContaining(["ग्रुप", "trading", "tips"]));
  });
});

describe("Tamil", () => {
  it("seeds", () => {
    expect(decide("venaam")).toBe("REJECT");
    expect(decide("வேண்டாம்")).toBe("REJECT");
    expect(decide("anuppunga")).toBe("APPROVE");
    expect(decide("pesanum")).toBe("TALK");
    expect(decide("niruthu")).toBe("STOP_ALL");
    expect(yesNo("aama")).toBe("YES");
    expect(yesNo("sari")).toBe("YES");
    expect(yesNo("illa")).toBe("NO");
  });
  it("approve followed by illa, venaam is REJECT", () => {
    expect(decide("approve pannunga… illa, venaam")).toBe("REJECT");
  });
});

describe("Telugu", () => {
  it("seeds", () => {
    expect(decide("vaddu")).toBe("REJECT");
    expect(decide("వద్దు")).toBe("REJECT");
    expect(decide("pampandi")).toBe("APPROVE");
    expect(decide("matladali")).toBe("TALK");
    expect(decide("aapandi")).toBe("STOP_ALL");
    expect(yesNo("avunu")).toBe("YES");
    expect(yesNo("ledu")).toBe("NO");
  });
  it("WhatsApp group trading tips is scam-likely", () => {
    expect(lex.matchScam("WhatsApp group lo trading tips vastunnayi").scamLikely).toBe(true);
  });
});

describe("English", () => {
  it("seeds", () => {
    expect(decide("reject")).toBe("REJECT");
    expect(decide("cancel it")).toBe("REJECT");
    expect(decide("approve")).toBe("APPROVE");
    expect(decide("connect me")).toBe("TALK");
    expect(resolveIntent(lex.matchIntents("stop all payments").intents, ["STOP_ALL", "NO"])).toBe("STOP_ALL");
    expect(yesNo("yes")).toBe("YES");
    expect(yesNo("ok")).toBe("YES");
    expect(yesNo("no")).toBe("NO");
    expect(decide("don't approve")).toBe("REJECT");
  });
  it("impersonation words are scam-likely on their own", () => {
    expect(lex.matchScam("customs officer said parcel").scamLikely).toBe(true);
    expect(lex.matchScam("medicine for my wife").scamLikely).toBe(false);
  });
});

describe("matching rules", () => {
  it("matches all five languages whatever the person chose", () => {
    expect(decide("vaddu")).toBe("REJECT");
    expect(decide("roko")).toBe("REJECT");
  });
  it("fuzzy matches 4+ grapheme words at edit distance 1 only", () => {
    expect(decide("manjoorr")).toBe("APPROVE");
    expect(decide("rokko")).toBe("REJECT");
    expect(decide("mnjr")).toBeNull();
  });
  it("matches contact names, fuzzily", () => {
    const names = ["Neha Kulkarni", "Rahul Kulkarni"];
    expect(lex.matchName("Neha", names)).toBe(0);
    expect(lex.matchName("Nena", names)).toBe(0);
    expect(lex.matchName("my son rahul", names)).toBe(1);
    expect(lex.matchName("Kulkarni", names)).toBeNull();
    expect(lex.matchName("nobody", names)).toBeNull();
  });
  it("detects the language of typed text", () => {
    expect(lex.detectLanguage("baat karao")).toBe("hi");
    expect(lex.detectLanguage("band kara")).toBe("mr");
    expect(lex.detectLanguage("ग्रुप मध्ये trading tips मिळतात")).toBe("mr");
    expect(lex.detectLanguage("रोको")).toBe("hi");
    expect(lex.detectLanguage("approve pannunga illa venaam")).toBe("ta");
    expect(lex.detectLanguage("WhatsApp group lo trading tips vastunnayi")).toBe("te");
    expect(lex.detectLanguage("வேண்டாம்")).toBe("ta");
    expect(lex.detectLanguage("yes please")).toBe("en");
  });
  it("builds a short Whisper prompt hint", () => {
    const hint = lex.promptHint("hi", ["Suresh", "Neha"]);
    expect(hint.startsWith("Suresh, Neha")).toBe(true);
    expect(hint.length).toBeLessThanOrEqual(200);
  });
});
