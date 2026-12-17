# Gateway NAS: offerte simili (istruzioni per il server Trasmec)

L'app "Richiesta cliente", dopo aver generato la bozza, cerca fra le offerte già fatte
quelle **simili a parole** alla richiesta del ticket (stessa macchina, stessi pezzi,
descrizioni simili). Le offerte stanno in:

```
\\NAS01\Archiviazione SAGE\Vendita Ricambi\Offerte\
```

PDF come `IT00126SPO00929R00.pdf` (numero offerta + revisione R00, R01…), testo corto:
cliente, "SPARE PARTS FOR <macchina>", commessa-disegno (`BE1134C-R007622`),
codici, descrizioni dei pezzi, "Internal ref. <ticket>".

Il gateway resta **in sola lettura** e con la stessa autenticazione (`X-Api-Key`,
più Cloudflare Access). Servono due endpoint e un indice.

## 1. Indice notturno

- Nuova sorgente `offerte` = la cartella sopra (ricorsiva). Solo `*.pdf`; escludere `#recycle`.
- Per ogni PDF: estrarre il testo (es. `pdftotext -layout`, o pdfplumber/pypdf).
  Un PDF che non si legge si salta e si scrive nel log, senza fermare il giro.
- Raggruppare per numero offerta (`IT\d+SPO\d+`, togliendo `R\d\d` finale):
  **tenere solo la revisione più alta**. File senza quel numero: tenerli col loro nome.
- Campi da salvare per offerta:
  - `id`: percorso **relativo** alla cartella Offerte (es. `2026\IT00126SPO00929R01.pdf`)
  - `nome`, `numero` (`IT00126SPO00929`), `revisione` (`R01`)
  - `cliente`: riga prima di "Messrs" o dopo l'indirizzo (best effort, può restare vuoto)
  - `macchine`: per ogni macchina dell'offerta la **riga blu** in testa alle posizioni:
    `SPARE PARTS FOR <modello>` e sotto `<matricola>-<disegno>` (es. `TKK24 BRZ STD-V` e
    `BA0985C-R006769` → matricola `BA0985C`). Matricola = `[AB][A-Z]\d{4}C` (due lettere per
    l'anno di vendita da AA = 2000, quattro cifre, C). Un'offerta può avere più macchine.
    È il dato più importante: l'app mette per prime le offerte della stessa macchina.
  - `data`: data offerta `gg/mm/aaaa` (prima data del documento), `ticket`: numero dopo "Internal ref."
  - `modificato` (`aaaa-mm-gg hh:mm`), `testo` (tutto il testo, senza l'intestazione fissa Trasmec:
    Via Bergamo, Tel., Partita IVA, C.C.I.A.A., Cap. Soc., Mail)
- Indice full-text consigliato: **SQLite FTS5** (`tokenize = 'unicode61 remove_diacritics 2'`)
  su `testo` + `cliente`, ricostruito ogni notte e in modo incrementale se il file è cambiato
  (confronto `modificato` + dimensione). Il giro notturno non deve bloccare `/cerca`.

## 2. `GET /offerte/simili?q=<termini>&n=<1..20>`

- `q`: termini separati da spazio, già scelti dall'app (max 30). Esempio:
  `TK35HPC BE1134C-R007622 upper bend`. Max 2000 caratteri, altrimenti 400.
- Query FTS5: ogni termine tra virgolette doppie (escape delle `"` interne), uniti con `OR`;
  ordinamento `bm25()` (più basso = più simile). I codici con trattino vanno cercati come frase.
- Risposta (200, JSON):

```json
{
  "indicizzate": 5400,
  "aggiornato": "2026-12-17T02:00:00Z",
  "risultati": [
    {
      "id": "2026\\IT00126SPO00929R00.pdf",
      "nome": "IT00126SPO00929R00.pdf",
      "numero": "IT00126SPO00929",
      "revisione": "R00",
      "cliente": "KRONOSPAN S.L.",
      "data": "16/09/2026",
      "ticket": "103886885",
      "modificato": "2026-09-16 10:12",
      "punteggio": 7.4,
      "estratto": "SPARE PARTS FOR TK35HPC\nUPPER BEND 45° FOR TK35HPC STD E05",
      "trovati": ["TK35HPC", "upper", "bend"],
      "macchine": [{ "matricola": "BE1134C", "modello": "TK35HPC" }]
    }
  ]
}
```

- `punteggio`: più alto = più simile (es. `-bm25`). `estratto`: le righe del testo che
  contengono i termini (max ~5 righe / 600 caratteri; `snippet()` di FTS5 va bene).
- `trovati`: i termini di `q` presenti nel testo dell'offerta (confronto senza maiuscole e accenti,
  a inizio parola: "chain" trova "chains"; "BF0779C" trova "BF0779C-R007860"). L'app ci calcola
  il perché del match e la percentuale; se manca, li ricava dall'estratto (meno preciso).
- L'app fa due chiamate: una con le sole matricole (`q=BF0779 BF0779C`) e una con tutti i termini.
  Una matricola deve trovare l'offerta anche se nel testo è attaccata al disegno
  (`BF0779C-R007860`): con FTS5 `unicode61` il trattino separa già i token; in più conviene
  indicizzare le matricole di `macchine` in una colonna a parte.
- Nessun risultato → `risultati: []` (non 404). Indice non ancora pronto → 503.

## 3. `GET /offerte/file?id=<id>`

- Restituisce il PDF con `Content-Type: application/pdf`.
- `id` è accettato **solo se è nell'indice** (lookup esatto): niente percorsi costruiti
  dall'input, niente `..`, niente percorsi assoluti. Altrimenti 404.

## Verifica

```
curl -H "X-Api-Key: …" "https://<gateway>/offerte/simili?q=TK35HPC%20upper%20bend&n=5"
curl -H "X-Api-Key: …" "https://<gateway>/offerte/file?id=<id dalla risposta>" -o prova.pdf
```

Lato app (`src/lib/nas.ts` → `offerteSimili`, `scaricaOfferta`) non serve altro: finché
l'endpoint manca il pannello mostra "Ricerca offerte non ancora attiva sul server NAS".
