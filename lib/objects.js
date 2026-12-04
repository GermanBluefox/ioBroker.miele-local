'use strict';

const namen = require('./names');

/**
 * Deklaratives Objektmodell: /State- und /Ident-Felder → ioBroker-States.
 * Enthält Rollen, Typen, Einheiten und Dekodierfunktionen.
 */

const enums = require('./enums');
const de = require('./enums_de');

const TEMP_SENTINEL = -32768; // "nicht verfügbar"

/**
 * [h, min] → Gesamtminuten (null bei fehlend).
 *
 * @param arr Zeit als [Stunden, Minuten]
 */
function timeToMinutes(arr) {
    if (!Array.isArray(arr) || arr.length < 2) {
        return null;
    }
    return arr[0] * 60 + arr[1];
}

/*
 * Restzeit nur, wenn es ein Programm gibt (seit 0.3.47).
 *
 * Die Spuelmaschine G5840 meldete am 16.10.2026 im Zustand "Aus" (Status 1) eine Restzeit
 * von [0, 1] - Rohwert des Geraets, im signierten GET /State nachgelesen. Durchgereicht
 * stand im Datenpunkt "0:01", und daraus wurde ein Programmende eine Minute in der Zukunft
 * berechnet, das nie kam. Ein ausgeschaltetes, fertiges oder nicht verbundenes Geraet hat
 * keine Restzeit; die Anzeige des Panels ist dann ein Ueberbleibsel.
 *
 * Nicht betroffen sind 2 (An), 3 (programmiert) und 4 (wartet auf Start): Dort zeigt das
 * Geraet die Dauer des gewaehlten Programms, und die ist eine echte Auskunft.
 */
const OHNE_RESTZEIT = new Set([1, 7, 255]);

/**
 * Setzt die Restzeit eines /State-Datensatzes auf 0, wenn das Geraet kein Programm hat.
 * Gibt den Datensatz unveraendert zurueck, wenn nichts zu tun ist, sonst eine Kopie.
 *
 * @param {Record<string, unknown>} state Rohantwort von /State
 * @returns {Record<string, unknown>} bereinigter Datensatz
 */
function restzeitBereinigen(state) {
    if (!state || !('RemainingTime' in state) || !OHNE_RESTZEIT.has(Number(state.Status))) {
        return state;
    }
    return { ...state, RemainingTime: [0, 0] };
}

/**
 * [h, min] → "H:MM"-String (wie mielecloudservice), null bei fehlend.
 *
 * @param arr Zeit als [Stunden, Minuten]
 */
function timeToHHMM(arr) {
    if (!Array.isArray(arr) || arr.length < 2) {
        return null;
    }
    return `${arr[0]}:${String(arr[1]).padStart(2, '0')}`;
}

// Deutsch mit englischem Fallback
/**
 * Status auf Deutsch, sonst der englische Bezeichner.
 *
 * @param {number} v Rohwert
 * @returns {string|null} Text
 */
function statusTextDe(v) {
    return de.statusDe(v) || enums.statusText(v);
}
/**
 * Programmart auf Deutsch, sonst der englische Bezeichner.
 *
 * @param {number} v Rohwert
 * @returns {string|null} Text
 */
function programTypeTextDe(v) {
    const eigen = de.programTypeDe(v);
    return eigen != null ? eigen : enums.programTypeText(v);
}
/**
 * Trockenstufe auf Deutsch, sonst der englische Bezeichner.
 *
 * @param {number} v Rohwert
 * @returns {string|null} Text
 */
function dryingStepTextDe(v) {
    const eigen = de.dryingStepDe(v);
    return eigen != null ? eigen : enums.dryingStepText(v);
}
/**
 * Klartext in der eingestellten Sprache.
 *
 * Bis 0.3.44 standen Status, Programm, Phase, Programmart und Trockenstufe immer auf Deutsch im
 * Datenpunkt - auch bei abgeschalteter Option `germanNames`. Texte in Datenpunkten muessen aber
 * englisch oder mehrsprachig sein; mit der Option ist es jetzt mehrsprachig. Ohne Angabe bleibt es
 * deutsch, wie bisher und wie die Voreinstellung der Option.
 *
 * WEITERE SPRACHEN (Option `textLanguage`). Steht in ctx.sprache eine der uebrigen neun
 * Sprachen, kommt der Text aus lib/werte.js (Home Assistant und eigene Uebersetzungen); fehlt
 * er dort, bleibt es beim englischen. 'de' und 'en' erzwingen die jeweilige Sprache. Ohne
 * ctx.sprache entscheidet wie bisher `germanNames`.
 *
 * @param {{german?: boolean, sprache?: string, deviceType?: number|null}|undefined} ctx Dekodier-Kontext
 * @param {() => string|null|undefined} deutsch liefert den deutschen Text
 * @param {() => string|null|undefined} englisch liefert den englischen Text
 * @param {string} [art] status | programType | dryingStep | phase | program
 * @param {number} [v] Rohwert
 * @returns {string|null|undefined} der Text in der eingestellten Sprache
 */
function inSprache(ctx, deutsch, englisch, art, v) {
    const sp = ctx && ctx.sprache;
    if (sp === 'de') {
        return deutsch();
    }
    if (sp === 'en') {
        return englisch();
    }
    if (sp && art) {
        // erst hier laden: lib/werte.js bindet seinerseits dieses Modul ein
        const t = require('./werte').datenpunktText(art, sp, ctx.deviceType, v);
        return t || englisch();
    }
    return ctx && ctx.german === false ? englisch() : deutsch();
}

/**
 * Text fuer einen Rohwert, den keine Tabelle kennt.
 *
 * Ohne Ersatz lieferte die Uebersetzung null, der Datenpunkt wurde dann gar nicht beschrieben -
 * und der Text des VORIGEN Programms blieb stehen. So meldete ein G7771 fuer sein Programm 201
 * "Eco" (Issue #13): nicht falsch zugeordnet, sondern veraltet. "Programm 201" ist ehrlich und
 * nennt gleich die Nummer, die in einem Fehlerbericht gebraucht wird.
 *
 * @param {string|null} text  uebersetzter Text oder null
 * @param {string} art        "Programm" oder "Phase"
 * @param {number} v          Rohwert
 * @returns {string|null} Text, Ersatztext oder null ohne Rohwert
 */
function mitErsatz(text, art, v) {
    if (text != null) {
        return text;
    }
    return v === undefined || v === null ? null : `${art} ${v}`;
}
/**
 * Programmname auf Deutsch.
 *
 * Wie bei den Phasen (siehe phaseTextDe) sind "kein Programm" und "keine Uebersetzung" mit ||
 * nicht zu unterscheiden: no_program ist bewusst auf einen leeren Text abgebildet, der aber als
 * falsy gilt. Die App zeigte deshalb den Rohwert "no_program" an.
 *
 * @param dt Miele-Geraetetyp
 * @param v Programm-ID
 */
function programTextDe(dt, v) {
    const en = enums.programText(dt, v);
    const eigen = de.programNameDe(en);
    return eigen != null ? eigen : lesbar(en);
}

/**
 * Englischen Enum-Wert lesbar machen, wenn es keine deutsche Fassung gibt.
 *
 * Die 410 Rezeptprogramme des Dampfgarers mit Mikrowelle (seit 0.3.41) haben keine deutschen
 * Namen; roh stuende dort "artichokes_small". "Artichokes small" ist nicht Deutsch, aber lesbar.
 *
 * @param {string|null} en  Enum-Wert
 * @returns {string|null} lesbarer Text
 */
function lesbar(en) {
    if (!en) {
        return en;
    }
    const t = String(en).replace(/_/g, ' ');
    return t.charAt(0).toUpperCase() + t.slice(1);
}
// Phase: erst numerische DE-Tabelle (Waschen/Spülen/Backofen), dann englisch-basierte DE-Map
// (deckt alle uebrigen Gerätetypen ab), sonst englischer Klartext.
/**
 * Phasentext auf Deutsch.
 *
 * Die Faelle "kein Programm" und "keine Uebersetzung vorhanden" sehen mit || gleich aus: die
 * Tabelle bildet not_running bewusst auf einen leeren Text ab, der ist aber falsy und liess den
 * Rohwert "not_running" durchschlagen. Deshalb hier ausdruecklich auf null pruefen.
 *
 * @param dt Miele-Geraetetyp
 * @param v Phasenwert
 */
function phaseTextDe(dt, v) {
    const eigen = de.phaseDe(dt, v);
    if (eigen != null) {
        return eigen;
    }
    const en = enums.phaseText(dt, v);
    const uebersetzt = de.phaseNameDe(en);
    if (uebersetzt != null) {
        return uebersetzt;
    }
    return lesbar(en);
}

/**
 * Miele-Temperatur (Hundertstel °C) → °C, Sentinel → null.
 *
 * @param v Temperatur in Hundertstel Grad Celsius
 */
function temp(v) {
    if (v == null || v === TEMP_SENTINEL) {
        return null;
    }
    return v / 100;
}

// Geraetetypen mit SmartGrid-Feld in RemoteEnable: Waschmaschinen, Trockner, Waschtrockner
// (dieselben Typen wie bei SpinningSpeed/DryingStep).
const SMARTGRID_TYPES = [1, 2, 3, 4, 5, 6, 24];

/**
 * true, wenn der einzelne Datenpunkt [sub] fuer [deviceType] angelegt/geschrieben werden soll.
 * Ergaenzt fieldAllowed() fuer Felder, deren Teilwerte nicht bei allen Geraeten Sinn ergeben.
 *
 * @param sub Name des Datenpunkts unter state.
 * @param deviceType Miele-Geraetetyp
 */
function stateAllowed(sub, deviceType) {
    for (const def of Object.values(STATE_FIELDS)) {
        const s = def.states.find(x => x.sub === sub);
        if (s) {
            return !s.deviceTypes || s.deviceTypes.includes(deviceType);
        }
    }
    return true;
}

/**
 * Zustands-Kanäle (Rohwert + optionaler Klartext) je /State-Feld.
 * decode(value, ctx) → { states: [{sub, val}] }
 * ctx = { deviceType, german } - german folgt der Adapteroption `germanNames` (fehlt sie: deutsch)
 */
const STATE_FIELDS = {
    Status: {
        states: [
            { sub: 'status', role: 'value', type: 'number', def: 0, name: 'Status (raw)' },
            { sub: 'statusText', role: 'text', type: 'string', def: '', name: 'Status' },
        ],
        decode: (v, ctx) => [
            { sub: 'status', val: v },
            {
                sub: 'statusText',
                val: inSprache(
                    ctx,
                    () => statusTextDe(v),
                    () => lesbar(enums.statusText(v)),
                    'status',
                    v,
                ),
            },
        ],
    },
    ProgramType: {
        states: [
            { sub: 'programType', role: 'value', type: 'number', def: 0, name: 'Program type (raw)' },
            { sub: 'programTypeText', role: 'text', type: 'string', def: '', name: 'Program type' },
        ],
        decode: (v, ctx) => [
            { sub: 'programType', val: v },
            {
                sub: 'programTypeText',
                val: inSprache(
                    ctx,
                    () => programTypeTextDe(v),
                    () => lesbar(enums.programTypeText(v)),
                    'programType',
                    v,
                ),
            },
        ],
    },
    ProgramID: {
        states: [
            { sub: 'programId', role: 'value', type: 'number', def: 0, name: 'Program (raw)' },
            { sub: 'programText', role: 'text', type: 'string', def: '', name: 'Program' },
        ],
        decode: (v, ctx) => [
            { sub: 'programId', val: v },
            {
                sub: 'programText',
                val: inSprache(
                    ctx,
                    () => mitErsatz(programTextDe(ctx.deviceType, v), 'Programm', v),
                    () => mitErsatz(lesbar(enums.programText(ctx.deviceType, v)), 'Program', v),
                    'program',
                    v,
                ),
            },
        ],
    },
    ProgramPhase: {
        states: [
            { sub: 'programPhase', role: 'value', type: 'number', def: 0, name: 'Phase (raw)' },
            { sub: 'programPhaseText', role: 'text', type: 'string', def: '', name: 'Phase' },
        ],
        decode: (v, ctx) => [
            { sub: 'programPhase', val: v },
            {
                sub: 'programPhaseText',
                val: inSprache(
                    ctx,
                    () => mitErsatz(phaseTextDe(ctx.deviceType, v), 'Phase', v),
                    () => mitErsatz(lesbar(enums.phaseText(ctx.deviceType, v)), 'Phase', v),
                    'phase',
                    v,
                ),
            },
        ],
    },
    RemainingTime: {
        states: [
            {
                sub: 'remainingMinutes',
                role: 'value.interval',
                type: 'number',
                unit: 'min',
                def: 0,
                name: 'Remaining time',
            },
            { sub: 'remainingHHMM', role: 'text', type: 'string', def: '', name: 'Remaining time (H:MM)' },
            // Voraussichtliches Programmende (wie mielecloudservice.estimatedEndTime). Der Wert wird
            // NICHT hier dekodiert (die Rohantwort kennt keine Uhrzeit), sondern in main.js aus
            // "jetzt + Restzeit" berechnet - hier nur die Objektanlage.
            { sub: 'estimatedEndTime', role: 'date', type: 'number', def: 0, name: 'Estimated end time' },
            { sub: 'estimatedEndTimeText', role: 'text', type: 'string', def: '', name: 'Estimated end time (HH:MM)' },
            // Fortschritt in Prozent: verstrichene Zeit durch (verstrichene + Restzeit). Wie das
            // Programmende in main.js berechnet (fortschritt), hier nur die Objektanlage. Die
            // Einheit % laesst den Admin daraus einen Fortschrittsbalken machen.
            { sub: 'progress', role: 'value', type: 'number', unit: '%', def: 0, name: 'Programme progress' },
            // true, solange Restzeit, verstrichene Zeit, Programmende und Fortschritt vom Adapter
            // hochgerechnet sind, weil das Geraet die Restzeit nicht weiterzaehlt (lib/restzeit.js).
            // Wie progress in main.js gesetzt, hier nur die Objektanlage.
            {
                sub: 'remainingEstimated',
                role: 'indicator',
                type: 'boolean',
                def: false,
                name: 'Remaining time estimated by the adapter',
            },
        ],
        decode: v => [
            { sub: 'remainingMinutes', val: timeToMinutes(v) },
            { sub: 'remainingHHMM', val: timeToHHMM(v) },
        ],
    },
    ElapsedTime: {
        states: [
            {
                sub: 'elapsedMinutes',
                role: 'value.interval',
                type: 'number',
                unit: 'min',
                def: 0,
                name: 'Elapsed time',
            },
            { sub: 'elapsedHHMM', role: 'text', type: 'string', def: '', name: 'Elapsed time (H:MM)' },
        ],
        decode: v => [
            { sub: 'elapsedMinutes', val: timeToMinutes(v) },
            { sub: 'elapsedHHMM', val: timeToHHMM(v) },
        ],
    },
    StartTime: {
        states: [
            { sub: 'startInMinutes', role: 'value.interval', type: 'number', unit: 'min', def: 0, name: 'Start delay' },
            { sub: 'startHHMM', role: 'text', type: 'string', def: '', name: 'Start delay (H:MM)' },
        ],
        decode: v => [
            { sub: 'startInMinutes', val: timeToMinutes(v) },
            { sub: 'startHHMM', val: timeToHHMM(v) },
        ],
    },
    TargetTemperature: {
        states: [
            {
                sub: 'targetTemperature',
                role: 'value.temperature',
                type: 'number',
                unit: '°C',
                def: 0,
                name: 'Target temperature',
            },
            {
                sub: 'targetTemperatureZone2',
                role: 'value.temperature',
                type: 'number',
                unit: '°C',
                def: 0,
                name: 'Target temperature zone 2',
            },
            {
                sub: 'targetTemperatureZone3',
                role: 'value.temperature',
                type: 'number',
                unit: '°C',
                def: 0,
                name: 'Target temperature zone 3',
            },
        ],
        decode: v => [
            { sub: 'targetTemperature', val: temp(v && v[0]) },
            { sub: 'targetTemperatureZone2', val: temp(v && v[1]) },
            { sub: 'targetTemperatureZone3', val: temp(v && v[2]) },
        ],
    },
    Temperature: {
        states: [
            { sub: 'temperature', role: 'value.temperature', type: 'number', unit: '°C', def: 0, name: 'Temperature' },
            {
                sub: 'temperatureZone2',
                role: 'value.temperature',
                type: 'number',
                unit: '°C',
                def: 0,
                name: 'Temperature zone 2',
            },
            {
                sub: 'temperatureZone3',
                role: 'value.temperature',
                type: 'number',
                unit: '°C',
                def: 0,
                name: 'Temperature zone 3',
            },
        ],
        decode: v => [
            { sub: 'temperature', val: temp(v && v[0]) },
            { sub: 'temperatureZone2', val: temp(v && v[1]) },
            { sub: 'temperatureZone3', val: temp(v && v[2]) },
        ],
    },
    SignalInfo: {
        states: [{ sub: 'signalInfo', role: 'indicator', type: 'boolean', def: false, name: 'Info signal' }],
        decode: v => [{ sub: 'signalInfo', val: !!v }],
    },
    SignalFailure: {
        states: [
            {
                sub: 'signalFailure',
                role: 'indicator.maintenance',
                type: 'boolean',
                def: false,
                name: 'Failure signal',
            },
        ],
        decode: v => [{ sub: 'signalFailure', val: !!v }],
    },
    SignalDoor: {
        states: [{ sub: 'signalDoor', role: 'sensor.door', type: 'boolean', def: false, name: 'Door open' }],
        decode: v => [{ sub: 'signalDoor', val: !!v }],
    },
    RemoteEnable: {
        // /State liefert RemoteEnable als [Fernsteuerung, SmartGrid, MobileStart] - dieselben drei
        // Werte in derselben Reihenfolge, die die Miele-Cloud als remoteEnable.{fullRemoteControl,
        // smartGrid, mobileStart} meldet. Bis 0.6.0 stand hier v[1] als MobileStart; das ist
        // SmartGrid. Belegt am 24.11.2026: Waschmaschine WWE 360 eines Testers [15,0,0] -> [15,0,1]
        // beim Freigeben von MobileStart; eigene Spuelmaschine G5840 [15,0,1] solange MobileStart
        // an war (Cloud mobileStart=true, DOP2 2/256 mobileControl=true); eigene Waschmaschine
        // WCR860 [7,1,0]/[15,1,0] bei Cloud smartGrid=true, mobileStart=false. Ebenso
        // ha-miele-at-lan (binary_sensor.py) und MieleRESTServer (RemoteEnable[2]).
        // Element 0 ist eine Bitmaske: 0 = Fernsteuerung im Geraetemenue aus, 15 = voll moeglich,
        // 7 = freigegeben, aber gerade nicht moeglich (ha-miele-at-lan: "enabled_but_not_possible";
        // eigene Waschmaschine im ausgeschalteten Zustand, beim Tester mit manuell gewaehltem
        // Programm). Die Cloud meldet fullRemoteControl=true auch fuer ausgeschaltete Geraete,
        // deshalb zaehlt Bit 3 (8) nicht mit.
        states: [
            {
                sub: 'fullRemoteControl',
                role: 'indicator',
                type: 'boolean',
                def: false,
                name: 'Remote control enabled',
            },
            {
                sub: 'smartGrid',
                role: 'indicator',
                type: 'boolean',
                def: false,
                name: 'SmartGrid enabled',
                // Nur Waschen/Trocknen: An Spuelmaschine und Backofen steht dort immer 0, auch mit
                // SmartStart im Geraetemenue - ein Datenpunkt "false" waere dort irrefuehrend.
                deviceTypes: SMARTGRID_TYPES,
            },
            { sub: 'mobileStart', role: 'indicator', type: 'boolean', def: false, name: 'MobileStart enabled' },
            { sub: 'remoteEnableRaw', role: 'json', type: 'string', def: '[]', name: 'RemoteEnable (raw)' },
        ],
        decode: (v, ctx) => {
            const liste = Array.isArray(v) ? v : null;
            const zahl = i => (liste && typeof liste[i] === 'number' ? liste[i] : null);
            const fern = zahl(0);
            const grid = zahl(1);
            const mobil = zahl(2);
            return [
                // Fehlt ein Element, bleibt der Datenpunkt unberuehrt (undefined wird nicht geschrieben).
                { sub: 'fullRemoteControl', val: fern === null ? undefined : (fern & ~8) !== 0 },
                {
                    sub: 'smartGrid',
                    val: grid === null || !stateAllowed('smartGrid', ctx && ctx.deviceType) ? undefined : grid !== 0,
                },
                { sub: 'mobileStart', val: mobil === null ? undefined : mobil !== 0 },
                { sub: 'remoteEnableRaw', val: JSON.stringify(v) },
            ];
        },
    },
    ProcessAction: {
        states: [{ sub: 'processAction', role: 'value', type: 'number', def: 0, name: 'Process action' }],
        decode: v => [{ sub: 'processAction', val: v }],
    },
    DeviceAction: {
        states: [{ sub: 'deviceAction', role: 'value', type: 'number', def: 0, name: 'Device action' }],
        decode: v => [{ sub: 'deviceAction', val: v }],
    },
    Light: {
        // sensor.light statt switch.light: der Datenpunkt zeigt nur an, geschaltet wird ueber
        // control.lightOn/lightOff. "switch.*" setzt laut Rollenkatalog common.write voraus.
        states: [{ sub: 'light', role: 'sensor.light', type: 'boolean', def: false, name: 'Light on' }],
        // Light: 0 = kein Licht/aus, 1 = an, 2 = aus (gerätespezifisch); >0 && !=2 → an
        decode: v => [{ sub: 'light', val: v === 1 }],
    },
    StandbyState: {
        states: [{ sub: 'standbyState', role: 'value', type: 'number', def: 0, name: 'Standby state' }],
        decode: v => [{ sub: 'standbyState', val: v }],
    },
    SpinningSpeed: {
        states: [{ sub: 'spinningSpeed', role: 'value', type: 'number', unit: 'rpm', def: 0, name: 'Spin speed' }],
        decode: v => [{ sub: 'spinningSpeed', val: v }],
    },
    DryingStep: {
        states: [
            { sub: 'dryingStep', role: 'value', type: 'number', def: 0, name: 'Drying step (raw)' },
            { sub: 'dryingStepText', role: 'text', type: 'string', def: '', name: 'Drying step' },
        ],
        decode: (v, ctx) => [
            { sub: 'dryingStep', val: v },
            {
                sub: 'dryingStepText',
                val: inSprache(
                    ctx,
                    () => dryingStepTextDe(v),
                    () => lesbar(enums.dryingStepText(v)),
                    'dryingStep',
                    v,
                ),
            },
        ],
    },
    SyncState: {
        states: [{ sub: 'syncState', role: 'value', type: 'number', def: 0, name: 'Sync state' }],
        decode: v => [{ sub: 'syncState', val: v }],
    },
    InternalState: {
        states: [{ sub: 'internalState', role: 'value', type: 'number', def: 0, name: 'Internal state' }],
        decode: v => [{ sub: 'internalState', val: v }],
    },
};

/**
 * Modellbezeichnung fuer Protokollzeilen - ohne angehaengte Seriennummer.
 *
 * Feldbericht 30.11.2026 (Forum, Trockner TE100CWP, protocolVersion 0, ohne XKM-Angaben): Dort
 * steht in DeviceIdentLabel.TechType "TE100CWP" gefolgt von Leerzeichen und der vollen
 * Fabrikationsnummer. Die Debug-Zeilen, die die Seriennummer eigentlich weglassen sollen
 * (kennung()), schrieben sie damit doch aus. Abgeschnitten wird ab dem ersten Wort, das eine
 * lange Ziffernfolge (ab 6 Stellen) enthaelt; Modellnamen mit Leerzeichen ("WCR860 WPS") bleiben.
 *
 * @param {unknown} techType Rohwert aus dem Ident
 * @returns {string} Modell ohne Nummern-Anhang, '' wenn nichts uebrig bleibt
 */
function modellKurz(techType) {
    const woerter = String(techType == null ? '' : techType)
        .trim()
        .split(/\s+/);
    const behalten = [];
    for (const w of woerter) {
        if (/\d{6,}/.test(w)) {
            break;
        }
        behalten.push(w);
    }
    return behalten.join(' ');
}

/**
 * /State fuer die Diagnose-Zeile im Debug-Log: kompakt, ohne ExtendedState.
 *
 * ExtendedState hat eine eigene Diagnose (extendedStateDiagnose) und ist lang. Die uebrigen
 * Felder von /State tragen keine Kennungen (keine Seriennummer, MAC oder IP), nur Zustand,
 * Programm, Zeiten und Signale.
 *
 * @param {Record<string, unknown>} state Rohantwort von /State
 * @returns {string} JSON-Text
 */
function stateDiagnose(state) {
    if (!state || typeof state !== 'object') {
        return '';
    }
    const kopie = { ...state };
    delete kopie.ExtendedState;
    return JSON.stringify(kopie);
}

/**
 * Ob ein Geraet lokal steuerbar ist, abgeleitet aus dem XKM-Modultyp.
 *
 * Feldbefund (eigene Geraete + Issue #25): Module der EK057-Klasse (ohne "S", z. B. "EK057"
 * 08.37) beantworten jeden DOP2-Schreibbefehl mit 404 - lokal read-only. Die neuere EK057S-Klasse
 * ("EK057S" 09.14, z. B. DGC 7880 X, G7766) nimmt DOP2 und Befehle an (200/204). Bei allen anderen
 * oder fehlenden Modultypen wird nichts behauptet ("unknown"). Es wird nur aus dem real gelesenen
 * Ident-Feld XKMIdentLabel.TechType abgeleitet, kein Wert erfunden.
 *
 * Zweite Quelle, nur wenn der Modultyp nichts sagt: ein VOLLSTAENDIGER Leaf-Scan, bei dem keine
 * einzige Adresse geantwortet hat. Ein solches Modul spricht kein DOP2 - also gibt es auch keine
 * lokale Steuerung ("no"). Feldbericht Merlin123 (04.12.2026, Trockner TE100CWP): xkmType leer,
 * 923 von 923 Adressen erledigt, 0 antworten; bis dahin stand hier "unknown".
 *
 * @param {string|null|undefined} xkmType Modultyp aus info.xkmType
 * @param {{alle: number, offen: number, gefunden: number, absagen: number}|null} [scan] Stand des
 *        Leaf-Scans (leafscan.fortschritt) samt Zahl der bestaetigten Absagen (404/101), falls einer
 *        vorliegt. Ohne eine einzige bestaetigte Absage (nur Stoerungen) wird nichts behauptet.
 * @returns {'yes'|'no'|'unknown'} lokale Steuerbarkeit
 */
function localControl(xkmType, scan) {
    const ausTyp = localControlAusTyp(xkmType);
    if (ausTyp !== 'unknown') {
        return ausTyp;
    }
    if (scan && scan.alle > 0 && scan.offen === 0 && scan.gefunden === 0 && scan.absagen > 0) {
        return 'no';
    }
    return 'unknown';
}

/**
 * Lokale Steuerbarkeit allein aus dem Modultyp (siehe localControl).
 *
 * @param {string|null|undefined} xkmType Modultyp aus info.xkmType
 * @returns {'yes'|'no'|'unknown'} lokale Steuerbarkeit
 */
function localControlAusTyp(xkmType) {
    const t = String(xkmType || '')
        .trim()
        .toUpperCase();
    if (!t) {
        return 'unknown';
    }
    if (/EK057S/.test(t)) {
        return 'yes';
    }
    if (/EK057(?!S)/.test(t)) {
        return 'no';
    }
    return 'unknown';
}

/** Ident-Felder → info-States (statisch). */
const IDENT_FIELDS = [
    { sub: 'connected', role: 'indicator.reachable', type: 'boolean', def: false, name: 'Connected / reachable' },
    {
        sub: 'techType',
        role: 'info.name',
        type: 'string',
        def: '',
        name: 'Model / TechType',
        path: ['DeviceIdentLabel', 'TechType'],
    },
    {
        sub: 'fabNumber',
        role: 'info.serial',
        type: 'string',
        def: '',
        name: 'Serial number',
        path: ['DeviceIdentLabel', 'FabNumber'],
    },
    {
        sub: 'matNumber',
        role: 'text',
        type: 'string',
        def: '',
        name: 'Material number',
        path: ['DeviceIdentLabel', 'MatNumber'],
    },
    { sub: 'deviceType', role: 'value', type: 'number', def: 0, name: 'Device type', path: ['DeviceType'] },
    {
        sub: 'xkmType',
        role: 'text',
        type: 'string',
        def: '',
        name: 'WiFi module type',
        path: ['XKMIdentLabel', 'TechType'],
    },
    {
        sub: 'xkmVersion',
        role: 'info.firmware',
        type: 'string',
        def: '',
        name: 'WiFi module firmware',
        path: ['XKMIdentLabel', 'ReleaseVersion'],
    },
    {
        sub: 'protocolVersion',
        role: 'value',
        type: 'number',
        def: 0,
        name: 'Protocol version',
        path: ['ProtocolVersion'],
    },
    // Abgeleitet aus xkmType (siehe localControl), kein eigener Ident-Pfad - deshalb ohne "path".
    // "yes" = EK057S-Klasse (DOP2 + Befehle), "no" = EK057-Klasse (lokal read-only, 404 auf jeden
    // Schreibbefehl) oder vollstaendiger Leaf-Scan ohne eine Antwort, "unknown" = sonst. Wird in
    // localControlSetzen geschrieben (nach dem Ident und am Ende des Leaf-Scans).
    {
        sub: 'localControl',
        role: 'text',
        type: 'string',
        def: 'unknown',
        name: 'Local control (yes/no derived from WiFi module)',
    },
];

/** Steuer-States (beschreibbar, per Opcode). Nur angelegt, wenn allowControl. */
const CONTROL_STATES = [
    { sub: 'start', role: 'button.start', type: 'boolean', def: false, name: 'Start program', opcode: 0x01 },
    { sub: 'stop', role: 'button.stop', type: 'boolean', def: false, name: 'Stop program', opcode: 0x37 },
    { sub: 'pause', role: 'button.pause', type: 'boolean', def: false, name: 'Pause program', opcode: 0x03 },
    { sub: 'powerOn', role: 'button', type: 'boolean', def: false, name: 'Switch on', opcode: 0x10 },
    { sub: 'powerOff', role: 'button', type: 'boolean', def: false, name: 'Switch off', opcode: 0x13 },
    { sub: 'lightOn', role: 'button', type: 'boolean', def: false, name: 'Light on', opcode: 0x0d },
    { sub: 'lightOff', role: 'button', type: 'boolean', def: false, name: 'Light off', opcode: 0x0e },
];

/**
 * Welche Befehle gerade sinnvoll sind (seit 0.5.0), je Befehl ein Datenpunkt control.can<Befehl>.
 *
 * Der Adapter rechnet sie bei jedem Zustandswechsel aus (lib/geraetemanager.js angebot). Die
 * Geraetekarten des Device-Managers blenden ihre Knoepfe damit live ein und aus - der Admin kann
 * Knoepfe nur ueber den Wert eines Datenpunkts ein- und ausblenden, nicht ueber eine Rechnung.
 * VIS und Skripte koennen dieselben Werte nutzen.
 */
const ANGEBOT_STATES = [
    { sub: 'canPowerOn', befehl: 'powerOn', name: 'Switching on possible' },
    { sub: 'canPowerOff', befehl: 'powerOff', name: 'Switching off possible' },
    { sub: 'canStart', befehl: 'start', name: 'Start possible' },
    { sub: 'canPause', befehl: 'pause', name: 'Pause possible' },
    { sub: 'canStop', befehl: 'stop', name: 'Stop possible' },
    // Licht (seit 0.5.2): je nach state.light genau einer der beiden true - und keiner, solange
    // das Geraet nicht erreichbar ist.
    { sub: 'canLightOn', befehl: 'lightOn', name: 'Switching the light on possible' },
    { sub: 'canLightOff', befehl: 'lightOff', name: 'Switching the light off possible' },
];

// Geräteart je DeviceType (für den Objektnamen).
const DEVICE_CATEGORY = {
    1: 'Waschmaschine',
    2: 'Trockner',
    24: 'Waschtrockner',
    7: 'Spülmaschine',
    12: 'Backofen',
    13: 'Backofen mit Mikrowelle',
    15: 'Dampfgarer',
    16: 'Dampfbackofen',
    17: 'Kaffeevollautomat',
    18: 'Kühlschrank',
    19: 'Gefrierschrank',
    20: 'Kühl-Gefrier-Kombination',
    21: 'Weinkühlschrank',
    23: 'Dunstabzug',
    25: 'Kochfeld',
    27: 'Mikrowelle',
    67: 'Wärmeschublade',
    68: 'Wärmeschublade',
};

/**
 * Die Kategorie einer Geraeteart (Waschen, Spuelen, Kochen …).
 *
 * @param {number} deviceType   Geraeteart aus dem Ident-Zweig
 * @returns {string|null} Kategorie oder null, wenn unbekannt
 */
function deviceCategory(deviceType) {
    return DEVICE_CATEGORY[deviceType] || null;
}

/**
 * Klartext-Zuordnung eines Rohwerts als common.states.
 *
 * WOZU. Der Adapter legt zu jedem Rohwert einen zweiten Datenpunkt mit dem Text an
 * (status/statusText). Das verdoppelt die Eintraege im Objektbaum, obwohl ioBroker den Fall
 * kennt: common.states bildet Zahl auf Text ab, der Wert bleibt die Zahl, die Oberflaeche
 * zeigt den Text, und Auswahllisten in VIS entstehen von selbst. Die *Text-Datenpunkte
 * bleiben trotzdem bestehen - sie zu entfernen wuerde bestehende Aufbauten zerschlagen.
 *
 * WARUM AUS DENSELBEN FUNKTIONEN. Die Texte kommen aus statusTextDe/programTypeTextDe/
 * phaseTextDe, also genau dort her, wo auch die *Text-Datenpunkte herkommen. Damit koennen
 * Liste und Text nicht auseinanderlaufen.
 *
 * WARUM EINE OBERGRENZE. Die Programmtabelle des Backofens hat 168 Eintraege; die gehoeren
 * nicht in jedes Objekt. Bis 64 Eintraege ist die Liste ein Gewinn, darueber Ballast.
 *
 * @param {string} sub      "status", "programType", "programPhase", "programId"
 * @param {number} deviceType
 * @param {boolean} german
 * @returns {object|undefined}
 */
/** Die Rohbezeichner, die in den Tabellen absichtlich ohne Text stehen. */
const LEERTEXTE = {
    no_program: { de: 'kein Programm', en: 'no program' },
    not_running: { de: 'läuft nicht', en: 'not running' },
};
const STATES_MAX = 64;
/**
 * Die Klartexttabelle zu einem Zustandsdatenpunkt - fuer die Auswahl im Admin.
 *
 * @param {string} sub          Name des Datenpunkts (status, programType, …)
 * @param {number} deviceType   Geraeteart
 * @param {boolean} german      deutsche statt englischer Texte
 * @param {string} [sprache]    Sprache der Text-Datenpunkte (Option `textLanguage`); geht vor
 * @returns {object|null} Tabelle Rohwert -> Text
 */
function zustandsTexte(sub, deviceType, german, sprache) {
    if (sprache === 'de' || sprache === 'en') {
        german = sprache === 'de';
        sprache = undefined;
    }
    const art = { status: 'status', programType: 'programType', programPhase: 'phase', programId: 'program' }[sub];
    let tabelle = null;
    let text = null;
    if (sub === 'status') {
        tabelle = enums.TABLES.StateStatus;
        text = k => (german ? statusTextDe(k) : enums.statusText(k));
    } else if (sub === 'programType') {
        tabelle = enums.TABLES.StateProgramType;
        text = k => (german ? programTypeTextDe(k) : enums.programTypeText(k));
    } else if (sub === 'programPhase') {
        const name = enums.BY_TYPE[deviceType] && enums.BY_TYPE[deviceType].phase;
        tabelle = name && enums.TABLES[name];
        text = k => (german ? phaseTextDe(deviceType, k) : enums.phaseText(deviceType, k));
    } else if (sub === 'programId') {
        const name = enums.BY_TYPE[deviceType] && enums.BY_TYPE[deviceType].program;
        tabelle = name && enums.TABLES[name];
        text = k => (german ? programTextDe(deviceType, k) : enums.programText(deviceType, k));
    }
    if (!tabelle) {
        return undefined;
    }
    const schluessel = Object.keys(tabelle);
    if (!schluessel.length || schluessel.length > STATES_MAX) {
        return undefined;
    }
    const aus = {};
    for (const k of schluessel) {
        // no_program und not_running sind in den Tabellen bewusst auf einen leeren Text
        // abgebildet (siehe phaseTextDe). In einer Auswahlliste waere eine leere Zeile
        // unbrauchbar und der nackte Bezeichner haesslich - deshalb hier ausgeschrieben.
        const roh = String(tabelle[k] == null ? '' : tabelle[k]);
        // Weitere Sprache: derselbe Text wie im *Text-Datenpunkt, sonst weiter wie auf Englisch
        const fremd = sprache && art ? require('./werte').datenpunktText(art, sprache, deviceType, Number(k)) : null;
        if (fremd) {
            aus[k] = fremd;
            continue;
        }
        const t = text(Number(k));
        // t === roh heisst: es gab keine Uebersetzung, durchgereicht wurde der Bezeichner.
        // Das gilt auch auf Englisch, wo "not_running" sonst so in der Liste stuende.
        if (t && t !== roh) {
            aus[k] = t;
            continue;
        }
        aus[k] = LEERTEXTE[roh] ? LEERTEXTE[roh][german ? 'de' : 'en'] : roh.replace(/_/g, ' ');
    }
    return aus;
}

// Gerätespezifische STATE_FIELDS nur beim passenden Gerätetyp anlegen/schreiben - sonst stünde z. B.
// die Schleuderdrehzahl auch bei Spülmaschine und Backofen (sinnlos). Key = STATE_FIELDS-Schlüssel,
// Wert = erlaubte deviceTypes. Nicht gelistete Felder gelten für ALLE Geräte (Status, Programm, …).
const FIELD_DEVICE_TYPES = {
    SpinningSpeed: [1, 3, 5, 24], // Schleuderdrehzahl: Waschmaschinen (auch Semi-Prof/Prof), Waschtrockner
    DryingStep: [2, 4, 6, 24], // Trockenstufe: Trockner (auch Semi-Prof/Prof), Waschtrockner
};

/**
 * true, wenn das STATE_FIELDS-Feld [key] für [deviceType] angelegt/geschrieben werden soll.
 *
 * @param key Schluessel aus STATE_FIELDS
 * @param deviceType Miele-Geraetetyp
 */
function fieldAllowed(key, deviceType) {
    const allowed = FIELD_DEVICE_TYPES[key];
    return !allowed || allowed.includes(deviceType);
}

// Deutsche Datenpunkt-Namen (überlappende Punkte an mielecloudservice angelehnt).
const DE_NAMES = {
    state: {
        status: 'Status (Rohwert)',
        statusText: 'Status',
        programType: 'Programmart (Rohwert)',
        programTypeText: 'Programmart',
        programId: 'Programmbezeichnung (Rohwert)',
        programText: 'Programmbezeichnung',
        programPhase: 'Programmphase (Rohwert)',
        programPhaseText: 'Programmphase',
        remainingMinutes: 'Restzeit (Minuten)',
        remainingHHMM: 'Restzeit',
        estimatedEndTime: 'Voraussichtliches Ende',
        estimatedEndTimeText: 'Voraussichtliches Ende (Uhrzeit)',
        progress: 'Programmfortschritt',
        remainingEstimated: 'Restzeit vom Adapter geschätzt',
        elapsedMinutes: 'Verstrichene Zeit (Minuten)',
        elapsedHHMM: 'Verstrichene Zeit',
        startInMinutes: 'Startvorwahl (Minuten)',
        startHHMM: 'Startvorwahl',
        targetTemperature: 'Zieltemperatur',
        targetTemperatureZone2: 'Zieltemperatur Zone 2',
        targetTemperatureZone3: 'Zieltemperatur Zone 3',
        temperature: 'Temperatur',
        temperatureZone2: 'Temperatur Zone 2',
        temperatureZone3: 'Temperatur Zone 3',
        signalInfo: 'Info-Signal',
        signalFailure: 'Störungssignal',
        signalDoor: 'Tür offen',
        fullRemoteControl: 'Fernsteuerung freigegeben',
        smartGrid: 'SmartGrid aktiv',
        mobileStart: 'MobileStart verfügbar',
        remoteEnableRaw: 'Fernsteuer-Freigabe (Rohwert)',
        processAction: 'Prozess-Aktion',
        deviceAction: 'Geräte-Aktion',
        light: 'Licht',
        standbyState: 'Standby-Zustand',
        spinningSpeed: 'Schleuderdrehzahl',
        dryingStep: 'Trockenstufe (Rohwert)',
        dryingStepText: 'Trockenstufe',
        syncState: 'Sync-Zustand',
        internalState: 'Interner Zustand',
    },
    info: {
        connected: 'Verbunden / Erreichbar',
        techType: 'Gerätetyp (Technik)',
        fabNumber: 'Seriennummer',
        matNumber: 'Materialnummer',
        deviceType: 'Gerätetyp',
        xkmType: 'Kommunikationsmodul-Typ',
        xkmVersion: 'Kommunikationsmodul-Firmware',
        protocolVersion: 'Protokollversion',
        localControl: 'Lokale Steuerung (ja/nein, aus dem Modultyp)',
    },
    control: {
        start: 'Programm starten',
        stop: 'Programm stoppen',
        pause: 'Programm pausieren',
        powerOn: 'Einschalten',
        powerOff: 'Ausschalten',
        lightOn: 'Licht an',
        lightOff: 'Licht aus',
        canPowerOn: 'Einschalten möglich',
        canPowerOff: 'Ausschalten möglich',
        canStart: 'Start möglich',
        canPause: 'Pause möglich',
        canStop: 'Stopp möglich',
        canLightOn: 'Licht einschalten möglich',
        canLightOff: 'Licht ausschalten möglich',
    },
};

/**
 * common.name für einen Datenpunkt als i18n-Objekt.
 *
 * Geliefert werden alle Sprachen, für die eine Übersetzung vorliegt - ioBroker empfiehlt elf.
 * Zuvor standen hier nur {en, de}, was die Repository-Pruefung mit 145 W1001-Warnungen
 * quittierte (eine je Datenpunkt). Fehlt zu einem Datenpunkt eine Uebersetzung, bleibt es beim
 * Vorhandenen statt eine Luecke zu erfinden.
 *
 * Bei german=false wird weiterhin nur Englisch verwendet - diese Einstellung ist ausdruecklich
 * dafuer da, alle Namen einsprachig zu halten.
 *
 * @param channel Kanal des Datenpunkts
 * @param sub Name des Datenpunkts im Kanal
 * @param en englischer Name
 * @param german deutsche Namen gewuenscht
 */
function nameFor(channel, sub, en, german) {
    if (!german) {
        return en;
    }
    const de = DE_NAMES[channel] && DE_NAMES[channel][sub];
    if (!de) {
        return en;
    }
    const weitere = (namen.SPRACHNAMEN[channel] || {})[sub];
    return Object.assign({ en, de }, weitere || {});
}

/**
 * Einen verschachtelten Wert ueber seinen Pfad holen, ohne an fehlenden Zweigen zu scheitern.
 *
 * @param {object} obj      Ausgangsobjekt
 * @param {string[]} path   Schluessel der Reihe nach
 * @returns {unknown} gefundener Wert oder undefined
 */
function pathGet(obj, path) {
    let cur = obj;
    for (const p of path) {
        if (cur == null) {
            return undefined;
        }
        cur = cur[p];
    }
    return cur;
}

/**
 * Die EcoFeedback-Datenpunkte - Name, Rolle und Einheit an EINER Stelle.
 *
 * WARUM ZENTRAL. Bis 0.3.10 standen sie zweimal im Code: einmal in `ensureEcoObjects`
 * (legt sie an, sobald ein Geraet Werte liefert) und einmal in `aktualisiereEcoNamen`
 * (zieht sie beim Start nach, weil ein stehendes Geraet kein EcoFeedback liefert und die
 * erste Stelle dann nie durchlaeuft). Die beiden liefen auseinander: Die Umbenennung von
 * "Energieverbrauch" auf "Energie (Erwartung des Geraets)" wurde nur in der zweiten
 * gemacht. Beim Adapterstart stand danach der neue Name da - und sobald ein Programm lief,
 * setzte die erste Stelle den alten wieder ein. Am 04.09.2026 am laufenden Adapter
 * nachgesehen: Dort stand "Energieverbrauch", die Umbenennung war wirkungslos.
 *
 * Zwei Tabellen fuer dieselben drei Datenpunkte koennen nur auseinanderlaufen. Deshalb gibt
 * es jetzt diese eine, und test/eco.js prueft, dass beide Aufrufer daraus lesen.
 *
 * WAS DER ENERGIEWERT WIRKLICH IST (Stand 13.11.2026, WCR860, 31 Laeufe mit Messsteckdose):
 * Feld 25 des Eco-Leaf 2/6195 ist die HEIZENERGIE, die das Geraet fuer die Hauptwaesche VORGIBT -
 * geplante Heizzeit (Feld 26, in s) mal 2020 W, der Nennleistung des Heizstabs bei 230 V. Der Wert
 * wird einmal zu Beginn der Heizung gesetzt und nie nachgefuehrt. Er enthaelt weder Motor, Pumpen
 * und Elektronik noch die Heizung anderer Phasen; kalte und kurze Programme melden 0. Bei normalen
 * warmen Programmen trifft er die tatsaechliche Heizung, auf 230 V umgerechnet, auf +1 bis +3 %;
 * Hygiene 60 liegt 9-19 % darueber, lange Programme 10-26 % darunter (Nachheizen fehlt).
 *
 * Fruehere Fassungen nannten ihn "Erwartung des Geraets fuer das ganze Programm" (03.09.2026: 770 Wh
 * fest, die Steckdose mass 1158 Wh). Das war im Umfang falsch - es ist nur die Heizung.
 *
 * Den tatsaechlichen Verbrauch liefert nur eine Messsteckdose (history.measuredLast). Auch die
 * Summe aus Feld 25 und Feld 16 (Antriebsenergie) taugt nicht als Gesamtwert: an 56 Laeufen im
 * Mittel 40 % daneben.
 *
 * GERAETE OHNE 2/6195 (Spuelmaschine): Dort steht in eco.energy der Verbrauch des letzten Programms
 * aus der Differenz der Lebenszaehler des Geraets (2/1585 Feld 6.5, Einheitentyp beachtet) - dann
 * tragen die Punkte andere Namen (amtlich = true).
 *
 * Beim Wasser: Feld 21 zaehlt 5 ml je Impuls, gegen den Hauswasserzaehler auf 0,5 % belegt.
 *
 * ZUR ROLLE DES WASSERWERTS: `value` und nicht `value.volume` - letzteres beanstandet der
 * Repository-Pruefer.
 *
 * @param {boolean} german  Deutsche Namen? (Adapteroption `germanNames`)
 * @param {boolean} [amtlich] Energie stammt aus dem EcoFeedback des Geraets (2/1585)
 * @returns {object} Unterpfad -> gemeinsame common-Felder
 */
function ecoCommon(german, amtlich = false) {
    return {
        // "EcoFeedback" ist Mieles eigener Begriff und bleibt in jeder Sprache gleich - das
        // i18n-Objekt macht ihn trotzdem vollstaendig, damit die Pruefung nicht warnt.
        eco: { name: namen.SPRACHEN.reduce((o, sp) => ((o[sp] = 'EcoFeedback'), o), {}) },
        'eco.energy': {
            name: amtlich
                ? namen.text(
                      'Energie des letzten Programms (laut Gerät)',
                      'Energy of the last programme (appliance)',
                      german,
                  )
                : namen.text('Heizenergie (Vorgabe bei 230 V)', 'Heating energy (setpoint at 230 V)', german),
            role: 'value.power.consumption',
            unit: 'kWh',
        },
        'eco.energyWh': {
            name: amtlich
                ? namen.text(
                      'Energie des letzten Programms in Wh (laut Gerät)',
                      'Energy of the last programme in Wh (appliance)',
                      german,
                  )
                : namen.text(
                      'Heizenergie in Wh (Vorgabe bei 230 V, keine Messung)',
                      'Heating energy in Wh (setpoint at 230 V, not measured)',
                      german,
                  ),
            role: 'value.power.consumption',
            unit: 'Wh',
        },
        'eco.water': {
            name: namen.text('Wasserverbrauch', 'Water consumption', german),
            role: 'value',
            unit: 'l',
        },
        /*
         * WOHER die beiden Zahlen daneben stammen.
         *
         * Es gibt zwei Quellen, und sie sind unterschiedlich viel wert: Entweder das Geraet
         * fuehrt selbst ein EcoFeedback (DOP2 2/1585) - dann steht dort, was auch die
         * Miele-App anzeigt. Oder es fuehrt keines, und der Adapter zaehlt die Impulse des
         * Durchflusszaehlers (Feld 21 des Eco-Leaf, 5 ml je Impuls).
         *
         * Ohne diesen Hinweis liesse sich am Datenpunkt nicht erkennen, welcher Fall vorliegt -
         * und das ist der Unterschied zwischen einer Herstellerangabe und einer Hilfsrechnung.
         */
        'eco.source': {
            name: namen.text('Woher die Werte stammen', 'Source of these values', german),
            role: 'text',
        },
    };
}

/**
 * Dieselben Punkte, aber als Anlege-Liste - mit Typ und Vorgabewert.
 *
 * `ensureEcoObjects` braucht mehr als [ecoCommon] liefert: Ein Objekt, das erst entsteht,
 * muss auch Typ, Lese-/Schreibrecht und einen Vorgabewert mitbringen. Name, Rolle und
 * Einheit kommen aber aus derselben Quelle - genau darum geht es.
 *
 * @param {boolean} german      Deutsche Namen?
 * @param {boolean} rohfelder   Zusaetzlichen Diagnose-Datenpunkt anlegen?
 * @param {boolean} [amtlich]   Energie aus dem EcoFeedback des Geraets (siehe ecoCommon)
 */
function ecoStates(german, rohfelder, amtlich = false) {
    const gemeinsam = ecoCommon(german, amtlich);
    const liste = ['energy', 'energyWh', 'water'].map(sub => ({
        sub,
        common: { ...gemeinsam[`eco.${sub}`], type: 'number', read: true, write: false, def: 0 },
    }));
    liste.push({
        sub: 'source',
        common: { ...gemeinsam['eco.source'], type: 'string', read: true, write: false, def: '' },
    });
    // Der Rohfeld-Datenpunkt entsteht nur, wenn die Option gesetzt ist - sonst stuende bei
    // jedem Anwender ein leeres Diagnosefeld im Baum, das niemand braucht.
    if (rohfelder) {
        liste.push({
            sub: 'fieldsJson',
            common: {
                name: namen.text('Alle Eco-Rohfelder (Fehlersuche)', 'All raw eco fields (diagnostics)', german),
                role: 'json',
                type: 'string',
                read: true,
                write: false,
                def: '',
            },
        });
    }
    return liste;
}

module.exports = {
    STATE_FIELDS,
    zustandsTexte,
    IDENT_FIELDS,
    CONTROL_STATES,
    ANGEBOT_STATES,
    DE_NAMES,
    DEVICE_CATEGORY,
    deviceCategory,
    FIELD_DEVICE_TYPES,
    fieldAllowed,
    stateAllowed,
    nameFor,
    timeToMinutes,
    timeToHHMM,
    restzeitBereinigen,
    OHNE_RESTZEIT,
    temp,
    pathGet,
    TEMP_SENTINEL,
    ecoCommon,
    ecoStates,
    // fuer lib/werte.js: dieselben Texte wie in den Datenpunkten
    statusTextDe,
    programTypeTextDe,
    dryingStepTextDe,
    phaseTextDe,
    programTextDe,
    lesbar,
    localControl,
    modellKurz,
    stateDiagnose,
};
