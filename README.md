# Guardaroba — fase 1

Armadio digitale con AI, come web app installabile (PWA) per Android e iPhone.

- Foto dalla fotocamera o dalla galleria (anche più foto insieme)
- Scontorno sul telefono con @imgly/background-removal (licenza AGPL, gratuito)
- Scheda del capo compilata da Gemini (chiave gratuita di Google AI Studio, salvata solo sul telefono)
- Armadio a griglia con filtri per categoria, stagione e colore
- Dati solo sul telefono (IndexedDB), con backup/ripristino in un file JSON

Nessun passaggio di build: sono file statici. Basta pubblicare questa cartella su un hosting HTTPS
(es. GitHub Pages). Dopo ogni modifica, aumentare `VERSION` in `sw.js` per far arrivare l'aggiornamento.
