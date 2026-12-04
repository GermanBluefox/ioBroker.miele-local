'use strict';

/*
 * Eingefrorene Restzeit hochrechnen (lib/restzeit.js).
 *
 * Nachgestellt nach dem Feldbericht von Merlin123 (04.12.2026, Trockner TE100CWP): /State meldet
 * beim Programmstart RemainingTime [2, 35] und ElapsedTime [0, 0] und danach bis zum Ende nichts
 * anderes mehr. Abfragetakt im Betrieb 30 s.
 */

const { expect } = require('chai');
const rz = require('../lib/restzeit');

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 4, 9, 0, 0);

/** Eine Folge von Antworten durchspielen; liefert die Ergebnisse je Schritt. */
function lauf(schritte, merk = null) {
    const aus = [];
    for (const s of schritte) {
        const e = rz.schritt(merk, s);
        merk = e.merk;
        aus.push(e);
    }
    return aus;
}

/** Antworten alle 30 s von a bis b Minuten nach T0. */
function takt(a, b, weiteres) {
    const aus = [];
    for (let t = a * MIN; t <= b * MIN; t += 30_000) {
        aus.push({ jetzt: T0 + t, ...weiteres(t) });
    }
    return aus;
}

describe('Restzeit hochrechnen, wenn das Gerät sie nicht weiterzählt', () => {
    const eingefroren = () => ({ status: 5, rest: 155, verstrichen: 0 });

    it('Trockner TE100CWP: nach 3 min Stillstand wird geschätzt, Restzeit läuft nach der Uhr', () => {
        const e = lauf(takt(0, 60, eingefroren));
        // die ersten drei Minuten: Gerätewerte, keine Schätzung
        for (const x of e.slice(0, 6)) {
            expect(x.geschaetzt).to.equal(false);
        }
        const ab = e.findIndex(x => x.geschaetzt);
        expect(ab).to.equal(6); // 3 min nach der ersten Antwort
        expect(e[ab].neu).to.equal(true);
        expect(e[ab].rest).to.equal(152);
        expect(e[ab].verstrichen).to.equal(3);
        expect(e[ab + 1].neu).to.equal(false);
        const letzt = e[e.length - 1];
        expect(letzt.geschaetzt).to.equal(true);
        expect(letzt.rest).to.equal(95);
        expect(letzt.verstrichen).to.equal(60);
    });

    it('nie unter 0: nach Ablauf der Restzeit steht sie auf 0 ("gleich fertig")', () => {
        const e = lauf(takt(0, 170, eingefroren));
        const letzt = e[e.length - 1];
        expect(letzt.geschaetzt).to.equal(true);
        expect(letzt.rest).to.equal(0);
        expect(letzt.verstrichen).to.equal(170);
        expect(rz.fortschrittGeschaetzt(0, true, 5, 0)).to.equal(99);
        expect(rz.fortschrittGeschaetzt(0, false, 5, 0)).to.equal(0);
        expect(rz.fortschrittGeschaetzt(40, true, 5, 10)).to.equal(40);
        expect(rz.fortschrittGeschaetzt(0, true, 7, 0)).to.equal(0);
        expect(rz.fortschrittGeschaetzt(0, true, 6, 0)).to.equal(99);
        expect(rz.fortschrittGeschaetzt(0, true, 9, 0)).to.equal(0);
    });

    it('ein Gerät, das selbst zählt, wird nie geschätzt', () => {
        const e = lauf(
            takt(0, 60, t => ({ status: 5, rest: 155 - Math.floor(t / MIN), verstrichen: Math.floor(t / MIN) })),
        );
        expect(e.some(x => x.geschaetzt)).to.equal(false);
    });

    it('Restzeit konstant, verstrichene Zeit zählt (Trockner mit Sensorphase): keine Schätzung', () => {
        const e = lauf(takt(0, 30, t => ({ status: 5, rest: 40, verstrichen: Math.floor(t / MIN) })));
        expect(e.some(x => x.geschaetzt)).to.equal(false);
    });

    it('zwei Abfragen reichen nicht ohne die Frist - und die Frist nicht ohne zwei Abfragen', () => {
        // drei Antworten innerhalb einer Minute
        let e = lauf([0, 20_000, 40_000].map(t => ({ jetzt: T0 + t, ...eingefroren() })));
        expect(e.some(x => x.geschaetzt)).to.equal(false);
        // zwei Antworten im Abstand von 10 min: nur eine weitere Abfrage
        e = lauf([0, 10 * MIN].map(t => ({ jetzt: T0 + t, ...eingefroren() })));
        expect(e.some(x => x.geschaetzt)).to.equal(false);
        // drei Antworten über 4 min verteilt: geschätzt
        e = lauf([0, 2 * MIN, 4 * MIN].map(t => ({ jetzt: T0 + t, ...eingefroren() })));
        expect(e[2].geschaetzt).to.equal(true);
        expect(e[2].rest).to.equal(151);
    });

    it('meldet das Gerät später andere Werte, gelten wieder die Gerätewerte', () => {
        const e = lauf([
            ...takt(0, 10, eingefroren),
            { jetzt: T0 + 10.5 * MIN, status: 5, rest: 140, verstrichen: 11 },
        ]);
        expect(e[e.length - 2].geschaetzt).to.equal(true);
        const letzt = e[e.length - 1];
        expect(letzt.geschaetzt).to.equal(false);
        expect(letzt.merk.rest).to.equal(140);
    });

    it('Pause: die Schätzung bleibt stehen und zählt danach weiter', () => {
        const e = lauf([
            ...takt(0, 10, eingefroren),
            ...takt(10.5, 30, () => ({ status: 6, rest: 155, verstrichen: 0 })),
            ...takt(30.5, 40, eingefroren),
        ]);
        const bei = min => e[Math.round(min * 2)];
        expect(bei(10).rest).to.equal(145);
        // in der Pause: geschätzt, aber stehend (eine Abfragespanne wird noch mitgezählt)
        expect(bei(20).geschaetzt).to.equal(true);
        expect(bei(20).rest).to.equal(145);
        expect(bei(30).rest).to.equal(145);
        // weiter: 10 min Betrieb nach der Pause
        expect(bei(40).rest).to.equal(135);
        expect(bei(40).verstrichen).to.equal(20);
    });

    it('Programmende, Aus, nicht verbunden: Schätzung endet sofort', () => {
        for (const status of [1, 2, 7, 255]) {
            const e = lauf([...takt(0, 10, eingefroren), { jetzt: T0 + 10.5 * MIN, status, rest: 0, verstrichen: 0 }]);
            const letzt = e[e.length - 1];
            expect(letzt.geschaetzt, `Status ${status}`).to.equal(false);
            expect(letzt.merk, `Status ${status}`).to.equal(null);
        }
    });

    it('ohne Restzeit (0) wird nichts geschätzt', () => {
        const e = lauf(takt(0, 20, () => ({ status: 5, rest: 0, verstrichen: 0 })));
        expect(e.some(x => x.geschaetzt)).to.equal(false);
    });

    it('Adapterneustart mitten im Lauf: gezählt wird ab dem gemerkten Programmstart', () => {
        const start = T0 - 40 * MIN;
        const e = lauf(takt(0, 5, () => ({ ...eingefroren(), start, fortsetzung: true })));
        const ab = e.find(x => x.geschaetzt);
        expect(ab.rest).to.equal(155 - 43);
        expect(ab.verstrichen).to.equal(43);
    });

    it('frischer Programmstart: ein alter Startzeitpunkt zählt nicht', () => {
        const e = lauf(takt(0, 5, () => ({ ...eingefroren(), start: T0 - 300 * MIN, fortsetzung: false })));
        const ab = e.find(x => x.geschaetzt);
        expect(ab.rest).to.equal(152);
    });

    it('fehlende verstrichene Zeit zählt als 0; ungültige Restzeit: nichts', () => {
        let e = lauf(takt(0, 5, () => ({ status: 5, rest: 60, verstrichen: null })));
        expect(e[e.length - 1].geschaetzt).to.equal(true);
        e = lauf(takt(0, 5, () => ({ status: 5, rest: null, verstrichen: 0 })));
        expect(e.some(x => x.geschaetzt)).to.equal(false);
    });

    it('Gerät ohne verstrichene Zeit, das zählt und dann eine Restzeit hält (Aufheizen, 0:01): nie geschätzt', () => {
        const e = lauf([
            ...takt(0, 5, t => ({ status: 5, rest: 120 - Math.floor(t / MIN), verstrichen: 0 })),
            ...takt(5.5, 30, () => ({ status: 5, rest: 115, verstrichen: 0 })),
            ...takt(30.5, 60, () => ({ status: 5, rest: 1, verstrichen: 0 })),
        ]);
        expect(e.some(x => x.geschaetzt)).to.equal(false);
    });

    it('erstes Paar mit verstrichener Zeit > 0: nicht geschätzt', () => {
        const e = lauf(takt(0, 20, () => ({ status: 5, rest: 50, verstrichen: 30 })));
        expect(e.some(x => x.geschaetzt)).to.equal(false);
    });

    it('ändert das Gerät die Werte in der Pause, bleibt es beim Rest des Laufs bei den Gerätewerten', () => {
        const e = lauf([
            ...takt(0, 1, eingefroren),
            { jetzt: T0 + 1.5 * MIN, status: 6, rest: 150, verstrichen: 0 },
            ...takt(2, 20, () => ({ status: 5, rest: 150, verstrichen: 0 })),
        ]);
        expect(e.some(x => x.geschaetzt)).to.equal(false);
    });

    it('Neustart: alter Startzeitpunkt aus einem früheren Lauf (älter als die Restzeit) zählt nicht', () => {
        const e = lauf(takt(0, 5, () => ({ ...eingefroren(), start: T0 - 400 * MIN, fortsetzung: true })));
        const ab = e.find(x => x.geschaetzt);
        expect(ab.rest).to.equal(152);
    });

    it('Neustart während einer Schätzung: sofort weiter ab der gespeicherten verstrichenen Zeit', () => {
        const e = rz.schritt(null, {
            jetzt: T0,
            ...eingefroren(),
            fortsetzung: true,
            warGeschaetzt: true,
            gespeichertVerstrichen: 70,
            start: T0 - 90 * MIN, // inkl. 20 min Pause - die gespeicherte Laufzeit geht vor
        });
        expect(e.geschaetzt).to.equal(true);
        expect(e.neu).to.equal(false);
        expect(e.rest).to.equal(85);
        expect(e.verstrichen).to.equal(70);
        // überzogen vor dem Neustart: bleibt bei 0
        const u = rz.schritt(null, {
            jetzt: T0,
            ...eingefroren(),
            fortsetzung: true,
            warGeschaetzt: true,
            gespeichertVerstrichen: 170,
        });
        expect(u.geschaetzt).to.equal(true);
        expect(u.rest).to.equal(0);
        // ohne Fortsetzung (frischer Start) zählt das alte Kennzeichen nicht
        const f = rz.schritt(null, {
            jetzt: T0,
            ...eingefroren(),
            fortsetzung: false,
            warGeschaetzt: true,
            gespeichertVerstrichen: 70,
        });
        expect(f.geschaetzt).to.equal(false);
    });

    it('alsZeit liefert [Stunden, Minuten] wie /State', () => {
        expect(rz.alsZeit(155)).to.deep.equal([2, 35]);
        expect(rz.alsZeit(0)).to.deep.equal([0, 0]);
        expect(rz.alsZeit(-3)).to.deep.equal([0, 0]);
        expect(rz.alsZeit(59.9)).to.deep.equal([0, 59]);
    });
});
