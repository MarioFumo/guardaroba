# Ponte di Guardaroba (Cloudflare, gratis)

Il ponte è un piccolo server che legge le **bacheche pubbliche di Pinterest** e passa le immagini all'app.
Serve perché Pinterest non permette alle pagine web di leggere le bacheche direttamente.
Si crea **una volta sola** e può essere usato da tutte le persone che usano l'app (basta inserire lo stesso indirizzo).

Il piano gratuito di Cloudflare Workers basta e avanza: nessuna carta di credito.

## Come crearlo (dal telefono, circa 5 minuti)

1. Vai su **dash.cloudflare.com/sign-up** e crea un account gratuito (conferma l'email).
2. Nel menu apri **Workers e Pages** (a volte è dentro "Compute") e tocca **Crea** → **Worker**.
3. Scegli il modello **"Hello World"**, chiama il worker `guardaroba-ponte` e tocca **Deploy / Distribuisci**.
4. Tocca **Modifica codice** (Edit code). Cancella tutto il codice che c'è.
5. Apri in un'altra scheda il codice del ponte:
   **https://raw.githubusercontent.com/MarioFumo/guardaroba/main/ponte/worker.js**
   tieni premuto sul testo → **Seleziona tutto** → **Copia**.
6. Torna su Cloudflare, incolla il codice al posto di quello cancellato e tocca **Deploy / Distribuisci**.
7. Copia l'indirizzo del worker: è tipo `https://guardaroba-ponte.TUONOME.workers.dev`.
8. Nell'app apri **Impostazioni → Ponte per Pinterest**, incolla l'indirizzo e tocca **Salva e verifica**.

Fatto. Ora nella scheda **Ispirazione** incolli il link di una bacheca (dall'app Pinterest: apri la bacheca → Condividi → Copia link) e tocca **Collega**.

## Note

- Le bacheche devono essere **pubbliche** (quelle segrete non si possono leggere).
- L'app controlla le bacheche al massimo ogni 6 ore, quando apri la scheda Ispirazione, e importa fino a 12 idee nuove per bacheca ogni volta. Con "Cerca idee nuove ora" lo fai subito.
- Il ponte risponde solo all'app Guardaroba (indirizzo `mariofumo.github.io`): non è un servizio aperto a tutti.
- Se un giorno il codice del ponte cambia, basta ripetere i passi 4-6.
