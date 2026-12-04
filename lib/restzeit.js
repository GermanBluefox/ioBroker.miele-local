'use strict';

/*
 * Eingefrorene Restzeit hochrechnen (Dezember 2026, nach 0.7.0).
 *
 * Feldbericht Merlin123, 04.12.2026 (Trockner TE100CWP, xkmType leer, protocolVersion 0, kein
 * DOP2-Leaf antwortet): /State meldet RemainingTime [2, 35] und ElapsedTime [0, 0] genau einmal,
 * beim Programmstart. Danach aendert sich die Antwort bis zum Programmende nicht mehr, waehrend
 * Display und App herunterzaehlen. Restzeit, verstrichene Zeit, Fortschritt und Programmende
 * standen dadurch den ganzen Lauf ueber still. Eine andere Quelle gibt es an diesem Geraet nicht.
 *
 * Der Adapter rechnet in diesem Fall selbst weiter: anfaengliche Restzeit minus die Zeit, die das
 * Programm seither laeuft, nach der Uhr. Gekennzeichnet wird das in state.remainingEstimated.
 *
 * WANN GILT DIE RESTZEIT ALS EINGEFROREN?
 * - Das Geraet ist in Betrieb (Status 5), meldet eine Restzeit > 0 und eine verstrichene Zeit von 0.
 * - Es ist das ERSTE Wertepaar des Laufs: Seit dem Wechsel auf "in Betrieb" hat das Geraet weder
 *   Restzeit noch verstrichene Zeit je geaendert. Ein Geraet, das selbst zaehlt und nur kurz eine
 *   Restzeit haelt (Aufheizen, "0:01" am Ende), hat bis dahin laengst andere Werte gemeldet und
 *   wird nie geschaetzt.
 * - Dieses Paar bleibt ueber mindestens MIN_ABFRAGEN weitere Antworten UND mindestens FRIST_MS
 *   Betriebszeit unveraendert.
 *
 * WAS GILT DANN?
 * - Restzeit = gemeldete Restzeit - gelaufene Minuten, nie unter 0 (bei 0: "gleich fertig").
 * - Verstrichene Zeit = gelaufene Minuten.
 * - Gezaehlt wird nur, solange das Geraet in Betrieb ist. In Pause (6) und "Programm
 *   unterbrochen" (9) bleibt die Schaetzung stehen; nach dem Weiterlaufen zaehlt sie weiter.
 * - Meldet das Geraet ein anderes Wertepaar, gelten sofort und fuer den Rest des Laufs wieder die
 *   Geraetewerte.
 * - Jeder andere Status (Ende, Aus, nicht verbunden …) beendet die Schaetzung.
 *
 * ADAPTERNEUSTART MITTEN IM LAUF. Das Gedaechtnis lebt nur im Speicher. War die Restzeit vor dem
 * Neustart geschaetzt (state.remainingEstimated), wird sofort weitergeschaetzt, und zwar ab der
 * zuletzt geschriebenen verstrichenen Zeit - so springt nichts zurueck, und Pausen bleiben
 * herausgerechnet. Sonst zaehlt die Zeit ab dem Programmstart (history.runningSince), aber nur,
 * wenn er plausibel ist: Liegt er weiter zurueck als die gemeldete Restzeit (ein alter Wert aus
 * einem frueheren Lauf), zaehlt die Zeit ab der ersten Beobachtung.
 *
 * Rein: kein Zugriff auf ioBroker, die Uhrzeit kommt als Argument.
 */

/** In Betrieb - nur hier vergeht Programmzeit. */
const IN_BETRIEB = 5;

/** Pause, Programm unterbrochen: Schaetzung anhalten, nicht verwerfen. */
const ANGEHALTEN = new Set([6, 9]);

/** So lange muss das Wertepaar im Betrieb unveraendert bleiben. */
const FRIST_MS = 3 * 60_000;

/** So viele weitere Antworten mit demselben Wertepaar mindestens. */
const MIN_ABFRAGEN = 2;

/**
 * Minuten als [Stunden, Minuten], wie /State sie liefert.
 *
 * @param {number} min Minuten (ganzzahlig, >= 0)
 * @returns {number[]} [h, m]
 */
function alsZeit(min) {
    const m = Math.max(0, Math.floor(Number(min) || 0));
    return [Math.floor(m / 60), m % 60];
}

/**
 * Einen Schritt der Schaetzung rechnen.
 *
 * @param {object|null} merk Gedaechtnis aus dem vorigen Aufruf (oder null)
 * @param {object} e Eingaben
 * @param {number} e.jetzt Uhrzeit in ms
 * @param {number|null|undefined} e.status Status des Geraets
 * @param {number|null|undefined} e.rest gemeldete Restzeit in Minuten
 * @param {number|null|undefined} e.verstrichen gemeldete verstrichene Zeit in Minuten
 * @param {number|null|undefined} [e.start] Startzeitpunkt des laufenden Programms (ms), falls bekannt
 * @param {boolean} [e.fortsetzung] das Programm lief schon vor dieser Antwort (z. B. Adapterneustart)
 * @param {boolean} [e.warGeschaetzt] state.remainingEstimated stand vor dieser Antwort auf true
 * @param {number|null} [e.gespeichertVerstrichen] zuletzt geschriebene verstrichene Zeit in Minuten
 * @returns {{merk: object|null, geschaetzt: boolean, neu?: boolean, rest?: number, verstrichen?: number}}
 *          neues Gedaechtnis; bei geschaetzt=true die zu verwendenden Werte in Minuten, neu=true
 *          beim Umschalten auf die Schaetzung
 */
function schritt(merk, e) {
    const { jetzt, status, rest, verstrichen, start, fortsetzung, warGeschaetzt, gespeichertVerstrichen } = e;
    const laeuft = status === IN_BETRIEB;
    if (!laeuft && !ANGEHALTEN.has(status)) {
        return { merk: null, geschaetzt: false };
    }
    const r = Number(rest);
    const v = verstrichen == null ? 0 : Number(verstrichen);
    if (rest == null || !Number.isFinite(r) || !Number.isFinite(v)) {
        return { merk: null, geschaetzt: false };
    }

    if (!merk || merk.rest !== r || merk.verstrichen !== v) {
        // Erste Beobachtung des Laufs oder das Geraet zaehlt selbst: Geraetewerte, neue Grundlage.
        // Nur das erste Paar eines Laufs kann ein eingefrorenes sein.
        const erstes = !merk && v === 0 && r > 0;
        const grundlage = {
            rest: r,
            verstrichen: v,
            letzt: jetzt,
            beobachtetMs: 0,
            abfragen: 0,
            gelaufenMs: 0,
            laeuftZuletzt: laeuft,
            erstes,
            geschaetzt: false,
        };
        if (erstes && fortsetzung) {
            const gv = Number(gespeichertVerstrichen);
            if (warGeschaetzt && gespeichertVerstrichen != null && Number.isFinite(gv) && gv >= 0) {
                // Vor dem Neustart geschaetzt: nahtlos weiter.
                grundlage.gelaufenMs = gv * 60_000;
                grundlage.geschaetzt = true;
            } else if (start > 0 && start <= jetzt && jetzt - start <= r * 60_000) {
                grundlage.gelaufenMs = jetzt - start;
            }
        }
        if (!grundlage.geschaetzt) {
            return { merk: grundlage, geschaetzt: false };
        }
        return ergebnis(grundlage, false);
    }

    // Dasselbe Wertepaar wie zuvor.
    const dt = Math.max(0, jetzt - merk.letzt);
    const neu = { ...merk, letzt: jetzt, laeuftZuletzt: laeuft };
    // Die Spanne zaehlt, wenn das Geraet zu ihrem Beginn lief.
    if (merk.laeuftZuletzt) {
        neu.gelaufenMs += dt;
        neu.beobachtetMs += dt;
    }
    if (laeuft) {
        neu.abfragen++;
    }
    let umgeschaltet = false;
    if (!neu.geschaetzt && neu.erstes && laeuft && neu.abfragen >= MIN_ABFRAGEN && neu.beobachtetMs >= FRIST_MS) {
        neu.geschaetzt = true;
        umgeschaltet = true;
    }
    if (!neu.geschaetzt) {
        return { merk: neu, geschaetzt: false };
    }
    return ergebnis(neu, umgeschaltet);
}

/**
 * Die geschaetzten Werte aus dem Gedaechtnis.
 *
 * @param {object} merk Gedaechtnis mit geschaetzt=true
 * @param {boolean} umgeschaltet ob gerade auf die Schaetzung umgeschaltet wurde
 * @returns {{merk: object, geschaetzt: boolean, neu: boolean, rest: number, verstrichen: number}} Ergebnis
 */
function ergebnis(merk, umgeschaltet) {
    const min = Math.floor(merk.gelaufenMs / 60_000);
    return {
        merk,
        geschaetzt: true,
        neu: umgeschaltet,
        rest: Math.max(0, merk.rest - min),
        verstrichen: merk.verstrichen + min,
    };
}

/**
 * Fortschritt bei geschaetzter Restzeit: ist sie abgelaufen, laeuft das Programm aber noch,
 * steht der Balken auf 99 statt zu verschwinden ("gleich fertig").
 *
 * @param {number} prozent nach geraetemanager.fortschritt berechnet
 * @param {boolean} geschaetzt ob die Restzeit geschaetzt ist
 * @param {number|null|undefined} status Status des Geraets
 * @param {number|null|undefined} rest Restzeit in Minuten
 * @returns {number} Prozent
 */
function fortschrittGeschaetzt(prozent, geschaetzt, status, rest) {
    // Wie geraetemanager.fortschritt: nur in Betrieb (5) und Pause (6).
    if (geschaetzt && (status === IN_BETRIEB || status === 6) && !(Number(rest) > 0)) {
        return 99;
    }
    return prozent;
}

module.exports = { schritt, alsZeit, fortschrittGeschaetzt, FRIST_MS, MIN_ABFRAGEN, IN_BETRIEB, ANGEHALTEN };
