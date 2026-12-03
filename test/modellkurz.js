'use strict';

/*
 * Protokoll-Kennung ohne Seriennummer und /State-Diagnosezeile (Feldbericht 30.11.2026).
 *
 * Ein Trockner TE100CWP (protocolVersion 0, ohne XKM-Angaben) meldet in TechType das Modell,
 * gefolgt von Leerzeichen und der Fabrikationsnummer. kennung() schrieb sie damit ins Debug-Log.
 */

const { expect } = require('chai');
const objdef = require('../lib/objects');

describe('modellKurz', () => {
    it('schneidet eine angehaengte Fabrikationsnummer ab', () => {
        expect(objdef.modellKurz('TE100CWP       13057800000212345678')).to.equal('TE100CWP');
        expect(objdef.modellKurz('TE100CWP 000212345678')).to.equal('TE100CWP');
    });

    it('laesst normale Modellnamen unveraendert', () => {
        expect(objdef.modellKurz('WCR860')).to.equal('WCR860');
        expect(objdef.modellKurz('H2469BP')).to.equal('H2469BP');
        expect(objdef.modellKurz('WCR860 WPS')).to.equal('WCR860 WPS');
        expect(objdef.modellKurz('  G5840  ')).to.equal('G5840');
    });

    it('leer bei fehlendem Wert', () => {
        expect(objdef.modellKurz(undefined)).to.equal('');
        expect(objdef.modellKurz(null)).to.equal('');
        expect(objdef.modellKurz('')).to.equal('');
        expect(objdef.modellKurz('13057800000212345678')).to.equal('');
    });
});

describe('stateDiagnose', () => {
    it('gibt /State ohne ExtendedState als JSON aus', () => {
        const roh = { Status: 5, RemainingTime: [1, 12], ElapsedTime: [0, 0], ExtendedState: 'AB'.repeat(40) };
        const text = objdef.stateDiagnose(roh);
        expect(JSON.parse(text)).to.deep.equal({ Status: 5, RemainingTime: [1, 12], ElapsedTime: [0, 0] });
        expect(roh.ExtendedState).to.have.length(80); // Original unangetastet
    });

    it('leer bei fehlender Antwort', () => {
        expect(objdef.stateDiagnose(null)).to.equal('');
        expect(objdef.stateDiagnose(undefined)).to.equal('');
    });
});
