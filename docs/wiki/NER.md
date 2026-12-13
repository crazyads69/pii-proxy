# NER (named-entity recognition)

Regexes find names with a known Vietnamese surname. NER adds names they cannot: a given name alone after an honorific (`nhờ anh Trí kiểm tra`), names without diacritics in prose, unusual surnames.

## Default model

`underthesea` — a Vietnamese CRF NER model (`ner_crf_2017_10_12`, ~175 KB) that ships inside the `underthesea` wheel on PyPI, so nothing is downloaded at run time. 1–4 ms per sentence on CPU.

The raw model labels too much (e.g. `Log`, `Ticket ABC-1234` as people). The sidecar keeps `PER` only and filters:

1. strips prefixes the model folds in (`Khách hàng`, `anh`, `user`, …);
2. every syllable must have **Vietnamese syllable structure** (initial consonant + vowel nucleus + valid final) — English words such as `Face`, `Portal`, `Zero` fail;
3. a 2+ syllable name must start with a **Vietnamese surname** (a closed set), unless it follows `anh/chị/tên là/…`;
4. a 1-syllable name needs Vietnamese diacritics or an honorific before it.

## Measured (`bun run eval:ner`, 600 labelled sentences)

| Context | Regex only | Regex + NER |
|---|---|---|
| Full name, common surname / in logs / English sentence / UPPER CASE | 100% | 100% |
| Rare surname (Quách, Kiều, Âu, Ninh, …) | 100% | 100% |
| Given name after `anh/chị/bạn` | 0% | **72%** |
| No diacritics | 67% | **80%** |
| All lower case | 0% | 0% |
| **Sentences with no person** (products, places, Title Case UI text): false positive rate | 0% | **0%** (64% before the filters) |

## Enable

`setup` enables it when the sidecar is installed. Manually:

```json
{ "ner": { "enabled": true } }
```

`ner.scopes` (default `user`, `tool_result`) limits which content is sent to the model; `ner.onError: "block"` refuses requests when NER fails (default `skip`).

## Other backends

The sidecar can run Hugging Face token-classification models or GLiNER if your machine can download them:

```bash
NER_BACKEND=hf NER_MODEL=NlpHUST/ner-vietnamese-electra-base   # needs torch + transformers
NER_BACKEND=gliner NER_MODEL=urchade/gliner_multi_pii-v1
```

Set the variables in the service environment (see [Operations](Operations#environment-for-the-service)).
