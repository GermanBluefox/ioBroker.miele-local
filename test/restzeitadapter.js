'use strict';

/*
 * Hochgerechnete Restzeit im Adapter: was applyState aus einer eingefrorenen /State-Antwort in die
 * Datenpunkte schreibt, und info.localControl nach einem Leaf-Scan ohne Antwort.
 *
 * main.js wird mit einer Attrappe von @iobroker/adapter-core geladen; es spricht kein Geraet
 * und keine ioBroker-Datenbank an. Date.now wird fuer die Dauer der Tests gestellt.
 */

const { expect } = require('chai');
const path = require('node:path');
const leafscan = require('../lib/leafscan');

const ID = '000155555555';

function adapterLaden() {
    const kern = require.resolve('@iobroker/adapter-core');
    const vorher = require.cache[kern];
    require.cache[kern] = {
        id: kern,
        filename: kern,
        loaded: true,
        exports: {
            Adapter: class {
                on() {}
            },
        },
    };
    const hauptdatei = path.join(__dirname, '..', 'main.js');
    delete require.cache[hauptdatei];
    try {
        return require(hauptdatei);
    } finally {
        if (vorher) {
            require.cache[kern] = vorher;
        } else {
            delete require.cache[kern];
        }
        delete require.cache[hauptdatei];
    }
}

function attrappe() {
    const a = adapterLaden()({});
    const zustaende = {};
    a.zustaende = zustaende;
    a.infos = [];
    a.namespace = 'miele-local.0';
    a.config = { germanNames: true, cycleHistory: false };
    a.devices = {};
    a.log = { debug() {}, info: t => a.infos.push(t), warn() {}, error() {} };
    a.getStateAsync = async id => zustaende[id] || null;
    a.setStateAsync = async (id, st) => {
        zustaende[id] = { ...st };
    };
    a.setStateChangedAsync = a.setStateAsync;
    a.getObjectAsync = async () => ({ type: 'state', common: {} });
    a.leafScanBeimEinschalten = async () => {};
    a.ensureStartObjects = async () => {};
    return a;
}

const wert = (a, sub) => (a.zustaende[`${ID}.${sub}`] || {}).val;

describe('Adapter: eingefrorene Restzeit (Trockner TE100CWP)', () => {
    const echt = Date.now;
    let jetzt;
    const uhr = { tick: ms => (jetzt += ms) };
    beforeEach(() => {
        jetzt = new Date(2026, 11, 4, 9, 0, 0).getTime();
        Date.now = () => jetzt;
    });
    afterEach(() => {
        Date.now = echt;
    });

    it('schätzt nach 3 min, kennzeichnet, rechnet Ende und Fortschritt mit; Programmende beendet es', async () => {
        const a = attrappe();
        a.zustaende[`${ID}.state.status`] = { val: 4 };
        const antwort = { Status: 5, RemainingTime: [2, 35], ElapsedTime: [0, 0] };
        await a.applyState(ID, antwort);
        expect(wert(a, 'state.remainingHHMM')).to.equal('2:35');
        expect(wert(a, 'state.remainingEstimated')).to.equal(false);
        for (let i = 0; i < 20; i++) {
            uhr.tick(30_000);
            await a.applyState(ID, { ...antwort });
        }
        // 10 min nach dem Start
        expect(wert(a, 'state.remainingEstimated')).to.equal(true);
        expect(wert(a, 'state.remainingMinutes')).to.equal(145);
        expect(wert(a, 'state.remainingHHMM')).to.equal('2:25');
        expect(wert(a, 'state.elapsedMinutes')).to.equal(10);
        expect(wert(a, 'state.elapsedHHMM')).to.equal('0:10');
        expect(wert(a, 'state.progress')).to.equal(6);
        expect(wert(a, 'state.estimatedEndTime')).to.equal(Date.now() + 145 * 60_000);
        expect(a.infos.filter(t => /stands still at 2:35/.test(t))).to.have.length(1);
        // die Rohantwort bleibt unveraendert
        expect(antwort.RemainingTime).to.deep.equal([2, 35]);

        // Push ohne Restzeit: nichts aendert sich
        await a.applyState(ID, { Light: 2 });
        expect(wert(a, 'state.remainingMinutes')).to.equal(145);
        expect(wert(a, 'state.remainingEstimated')).to.equal(true);

        // Pause: die Schaetzung steht
        uhr.tick(30_000);
        await a.applyState(ID, { ...antwort, Status: 6 });
        for (let i = 0; i < 20; i++) {
            uhr.tick(30_000);
            await a.applyState(ID, { ...antwort, Status: 6 });
        }
        expect(wert(a, 'state.remainingMinutes')).to.equal(145);
        expect(wert(a, 'state.remainingEstimated')).to.equal(true);
        uhr.tick(30_000);
        await a.applyState(ID, { ...antwort });
        expect(wert(a, 'state.remainingMinutes')).to.equal(145);
        uhr.tick(60_000);
        await a.applyState(ID, { ...antwort });
        expect(wert(a, 'state.remainingMinutes')).to.equal(144);

        // ueberzogen: Restzeit 0, Balken bleibt auf 99, Ende = jetzt statt leer
        uhr.tick(150 * 60_000);
        await a.applyState(ID, { ...antwort });
        expect(wert(a, 'state.remainingMinutes')).to.equal(0);
        expect(wert(a, 'state.progress')).to.equal(99);
        expect(wert(a, 'state.remainingEstimated')).to.equal(true);
        expect(wert(a, 'state.estimatedEndTime')).to.equal(Date.now());
        expect(wert(a, 'state.estimatedEndTimeText')).to.match(/^\d\d:\d\d$/);

        // Programmende (Status 7, Phase 11012)
        uhr.tick(30_000);
        await a.applyState(ID, { Status: 7, ProgramPhase: 11012, RemainingTime: [2, 35], ElapsedTime: [0, 0] });
        expect(wert(a, 'state.remainingEstimated')).to.equal(false);
        expect(wert(a, 'state.remainingMinutes')).to.equal(0);
        expect(wert(a, 'state.progress')).to.equal(0);
    });

    it('Adapterneustart mitten in der Schätzung: kein Rücksprung auf den Rohwert', async () => {
        const a = attrappe();
        a.config.cycleHistory = true;
        a.zustaende[`${ID}.state.status`] = { val: 5 };
        a.zustaende[`${ID}.state.remainingEstimated`] = { val: true };
        a.zustaende[`${ID}.state.elapsedMinutes`] = { val: 70 };
        a.zustaende[`${ID}.history.runningSince`] = { val: Date.now() - 90 * 60_000 };
        await a.applyState(ID, { Status: 5, RemainingTime: [2, 35], ElapsedTime: [0, 0] });
        expect(wert(a, 'state.remainingEstimated')).to.equal(true);
        expect(wert(a, 'state.remainingMinutes')).to.equal(85);
        expect(wert(a, 'state.elapsedMinutes')).to.equal(70);
    });

    it('Adapterneustart vor der Erkennung: gezählt wird ab history.runningSince', async () => {
        const a = attrappe();
        a.config.cycleHistory = true;
        a.zustaende[`${ID}.state.status`] = { val: 5 };
        a.zustaende[`${ID}.history.runningSince`] = { val: Date.now() - 40 * 60_000 };
        const antwort = { Status: 5, RemainingTime: [2, 35], ElapsedTime: [0, 0] };
        await a.applyState(ID, { ...antwort });
        expect(wert(a, 'state.remainingMinutes')).to.equal(155);
        for (let i = 0; i < 6; i++) {
            uhr.tick(30_000);
            await a.applyState(ID, { ...antwort });
        }
        expect(wert(a, 'state.remainingEstimated')).to.equal(true);
        expect(wert(a, 'state.remainingMinutes')).to.equal(155 - 43);
    });

    it('statusPlausibel: "Aus" mitten in der Schätzung wird wie sonst zunächst verworfen', async () => {
        const a = attrappe();
        a.zustaende[`${ID}.state.status`] = { val: 4 };
        const antwort = { Status: 5, RemainingTime: [2, 35], ElapsedTime: [0, 0] };
        for (let i = 0; i <= 10; i++) {
            await a.applyState(ID, { ...antwort });
            uhr.tick(30_000);
        }
        expect(wert(a, 'state.remainingEstimated')).to.equal(true);
        await a.applyState(ID, { Status: 1, RemainingTime: [0, 0], ElapsedTime: [0, 0] });
        expect(wert(a, 'state.status')).to.equal(5);
        expect(wert(a, 'state.remainingEstimated')).to.equal(true);
    });

    it('ein Gerät, das selbst zählt, behält seine Werte', async () => {
        const a = attrappe();
        for (let i = 0; i <= 20; i++) {
            const min = Math.floor(i / 2);
            await a.applyState(ID, { Status: 5, RemainingTime: [0, 90 - min], ElapsedTime: [0, min] });
            uhr.tick(30_000);
        }
        expect(wert(a, 'state.remainingEstimated')).to.equal(false);
        expect(wert(a, 'state.remainingMinutes')).to.equal(80);
        expect(wert(a, 'state.elapsedMinutes')).to.equal(10);
    });
});

describe('Adapter: info.localControl nach dem Leaf-Scan', () => {
    const scan = (antwortet, offen = 0) => {
        const bisher = {};
        // alle Adressen des Scans als bestaetigte Absage (404), eine davon ggf. als Treffer
        const liste = leafscan.adressen();
        liste.slice(offen).forEach((x, i) => {
            bisher[leafscan.schluessel(x.unit, x.attr)] =
                antwortet && i === 0
                    ? { antwortet: true, anzahl: 3 }
                    : { status: 404, bestaetigt: leafscan.BESTAETIGUNGEN };
        });
        return JSON.stringify(bisher);
    };

    it('vollständig ohne Antwort und xkmType leer: "no"; mit Antwort oder unvollständig: "unknown"', async () => {
        const a = attrappe();
        a.zustaende[`${ID}.info.xkmType`] = { val: '' };
        a.zustaende[`${ID}.collection.scanJson`] = { val: scan(false) };
        await a.localControlSetzen(ID);
        expect(wert(a, 'info.localControl')).to.equal('no');

        a.zustaende[`${ID}.collection.scanJson`] = { val: scan(true) };
        await a.localControlSetzen(ID);
        expect(wert(a, 'info.localControl')).to.equal('unknown');

        a.zustaende[`${ID}.collection.scanJson`] = { val: scan(false, 5) };
        await a.localControlSetzen(ID);
        expect(wert(a, 'info.localControl')).to.equal('unknown');

        // nur Stoerungen, keine bestaetigte Absage
        const stoerungen = {};
        for (const x of leafscan.adressen()) {
            stoerungen[leafscan.schluessel(x.unit, x.attr)] = { status: 'Fehler: timeout', stoerungen: 99 };
        }
        a.zustaende[`${ID}.collection.scanJson`] = { val: JSON.stringify(stoerungen) };
        await a.localControlSetzen(ID);
        expect(wert(a, 'info.localControl')).to.equal('unknown');
    });

    it('der Modultyp geht vor; applyIdent mit leerem xkmType nutzt den Scan', async () => {
        const a = attrappe();
        a.zustaende[`${ID}.collection.scanJson`] = { val: scan(false) };
        await a.localControlSetzen(ID, 'EK057S 09.14');
        expect(wert(a, 'info.localControl')).to.equal('yes');
        await a.applyIdent(ID, { DeviceType: 7, XKMIdentLabel: { TechType: '', ReleaseVersion: '' } });
        expect(wert(a, 'info.localControl')).to.equal('no');
    });
});
