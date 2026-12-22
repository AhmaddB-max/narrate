/**
 * Who made what the narrator is built from: shown in Settings → Voice → Credits.
 * The dictionary notices have to travel with the app, so `DICTIONARY_NOTICE` is
 * lib/text/speech/data/NOTICE.txt word for word (npm run test:speech compares them).
 */
export interface Credit {
  name: string;
  url: string;
  licence: string;
  what: string;
}

export const CREDITS: Credit[] = [
  { name: "Kokoro-82M by hexgrad", url: "https://github.com/hexgrad/kokoro", licence: "Apache License 2.0", what: "The natural narrator's voice model and voices." },
  { name: "misaki by hexgrad", url: "https://github.com/hexgrad/misaki", licence: "Apache License 2.0", what: "Pronunciation dictionaries, American and British." },
  { name: "The CMU Pronouncing Dictionary", url: "https://github.com/cmusphinx/cmudict", licence: "© 1993–2015 Carnegie Mellon University, notice below", what: "Pronunciations of names." },
  {
    name: "WikipediaHomographData by Google",
    url: "https://github.com/google-research-datasets/WikipediaHomographData",
    licence: "Apache License 2.0",
    what: "Examples used to learn when “read” is “red”.",
  },
  { name: "Standard Ebooks", url: "https://standardebooks.org", licence: "Public domain (CC0)", what: "Novels used to learn how sentences are built." },
  { name: "spaCy's English models by Explosion", url: "https://spacy.io", licence: "MIT License", what: "Used to label those sentences." },
];

export const DICTIONARY_NOTICE = `The data in this folder is built from these works (see scripts/build-lexicon.mjs).

1. misaki, https://github.com/hexgrad/misaki
   Copyright hexgrad. Licensed under the Apache License, Version 2.0
   (http://www.apache.org/licenses/LICENSE-2.0).
   Used for: lexicon-us.ts, lexicon-gb.ts, letters.ts. Changes: repacked, merged
   with CMUdict names, entries the engine derives by itself left out.

2. The CMU Pronouncing Dictionary, https://github.com/cmusphinx/cmudict
   Used for names in lexicon-us.ts and lexicon-gb.ts, and for letters.ts.

   Copyright (C) 1993-2015 Carnegie Mellon University. All rights reserved.

   Redistribution and use in source and binary forms, with or without
   modification, are permitted provided that the following conditions
   are met:

   1. Redistributions of source code must retain the above copyright
      notice, this list of conditions and the following disclaimer.
      The contents of this file are deemed to be source code.

   2. Redistributions in binary form must reproduce the above copyright
      notice, this list of conditions and the following disclaimer in
      the documentation and/or other materials provided with the
      distribution.

   This work was supported in part by funding from the Defense Advanced
   Research Projects Agency, the Office of Naval Research and the National
   Science Foundation of the United States of America, and by member
   companies of the Carnegie Mellon Sphinx Speech Consortium. We acknowledge
   the contributions of many volunteers to the expansion and improvement of
   this dictionary.

   THIS SOFTWARE IS PROVIDED BY CARNEGIE MELLON UNIVERSITY \`\`AS IS'' AND
   ANY EXPRESSED OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO,
   THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR
   PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL CARNEGIE MELLON UNIVERSITY
   NOR ITS EMPLOYEES BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
   SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
   LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
   DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
   THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
   (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
   OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.


3. WikipediaHomographData, https://github.com/google-research-datasets/WikipediaHomographData
   Copyright Google LLC. Licensed under the Apache License, Version 2.0.
   Used to train homographs.ts (and part of tagger.ts); only trained weights are stored.

4. Standard Ebooks, https://standardebooks.org : public-domain novels (CC0), and
   spaCy's en_core_web_trf / en_core_web_sm models (MIT, Explosion), used to
   label the training text of tagger.ts and homographs.ts.
`;
