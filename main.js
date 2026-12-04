'use strict';

/*
 * ioBroker.miele-local
 * Verbindet moderne Miele@Home-Geräte lokal ohne Internet (MieleH256/DOP2).
 */

const utils = require('@iobroker/adapter-core');
// Nur fuer die Herkunftsspalte der CSV-Ausdrucke. package.json liegt in jedem npm-Paket bei,
// auch wenn files[] sie nicht auffuehrt.
const paket = require('./package.json');
const { MieleCrypto } = require('./lib/crypto');
const { MieleDeviceApi } = require('./lib/api');
const { discover, scanSubnet, istMiele, subnetzVorlagen } = require('./lib/discovery');
const befehle = require('./lib/befehle');
const einschalten = require('./lib/einschalten');
const takt = require('./lib/takt');
const cloud = require('./lib/cloud');
const objdef = require('./lib/objects');
const namen = require('./lib/names');
const ecoRegel = require('./lib/eco');
const sammler = require('./lib/sammler');
const feldsuche = require('./lib/feldsuche');
const kontrolle = require('./lib/kontrolle');
const leafscan = require('./lib/leafscan');
const { ScanPlaner } = require('./lib/scanplaner');
const leafverlauf = require('./lib/leafverlauf');
const ids = require('./lib/ids');
const restzeit = require('./lib/restzeit');
const felder = require('./lib/felder');
const csvBauer = require('./lib/csv');
const datenpunkte = require('./lib/datenpunkte');
const { MieleZeitdienst } = require('./lib/zeitdienst');
const uhrzeit = require('./lib/uhrzeit');
const { registerUsedResource } = require('./lib/usedResources');

const { MielePushListener } = require('./lib/push');
const enroll = require('./lib/enroll');
const dop2 = require('./lib/dop2');
const geraetekontext = require('./lib/geraetekontext');
const stats = require('./lib/stats');
const { mussNachziehen } = require('./lib/objektabgleich');
const { MieleGeraeteManager, angebot, angebotLeeren, fortschritt } = require('./lib/geraetemanager');

/*
 * EcoFeedback: DOP2-Leaf 2/6195 (bislang nur Waschmaschinen liefern ihn).
 *
 * Die Feldindizes sind 1-basiert und modellabhängig. Stand 13.11.2026 (WCR860, 31 Läufe gegen
 * Messsteckdose) - die Tabelle darunter ist die GESCHICHTE dieser Zuordnung, nicht der Befund:
 *
 *   #25  Heizenergie-VORGABE der Hauptwäsche in Wh = #26 x 2020 W bei 230 V (keine Messung)
 *   #26  geplante Heizzeit in s
 *   #16  Antriebsenergie in Wh, zählt laufend, ohne Heizstab
 *   #21  Wasser, 5 ml je Impuls (÷ 200 = l)
 *   #4   Laufzeit in min (zählt aufwärts)
 *
 * Bis 0.3.x stand hier:
 *
 *   #25  Energie in Wh              2077 ≈ Cloud 1,9 kWh
 *   #26  Wasser in Hundertstellitern 3703 ≈ Cloud 34 l
 *
 * WIE DIESE ZUORDNUNG ZUSTANDE KAM - UND WARUM SIE ZWEIMAL FALSCH WAR
 *
 * Beide Felder wurden waehrend eines laufenden Programms gegen den Cloud-Adapter geprueft, der
 * denselben Verbrauch unabhaengig meldet. Davor standen zwei falsche Zuordnungen:
 *
 *   #40  Der urspruengliche Verdacht. Er stand ueber zehn Tage und drei voellig verschiedene
 *        Programme hinweg unveraendert auf 953 - als 95,3 l gelesen, was fuer einen Waschgang
 *        plausibel klang.
 *   #4   Der zweite Verdacht, an einem kurzen Programm gefasst: Feld 4 zeigte 17, die Cloud
 *        16 l. Es ist aber die LAUFZEIT IN MINUTEN. Bei einem Programm von 17 Minuten Laenge
 *        haben Minuten und Liter dieselbe Groessenordnung; bei einem langen faellt es sofort
 *        auf (130 Minuten gegen 34 Liter).
 *
 * Die Lehre: Ein einzelner Messpunkt beweist nichts. Erst der Verlauf ueber ein ganzes
 * Programm - und besser noch ueber verschieden lange Programme - trennt Zufall von Ursache.
 *
 * WAS NOCH OFFEN IST
 *
 * Die Bibliothek asyncmiele (droman42/asyncmiele) kennt fuer denselben Leaf zwei Groessen, die
 * hier bisher niemand gesucht hat: energy_wh_total und water_l_total, ausdruecklich als
 * LEBENSDAUER-Zaehler. Ihr Parser liest den Payload allerdings flach (u32 an Position 0, 4, 8),
 * waehrend dieses Geraet eine Feldstruktur mit Indizes liefert - beides gleichzeitig kann nicht
 * stimmen, vermutlich unterscheiden sich die Firmware-Generationen.
 *
 * In den Rohfeldern gibt es einen Kandidaten fuer einen solchen Absolutzaehler: Feld 5 stand
 * am 29.08.2026 auf 12007 und wuchs in vierzehn Stunden nur um 7 - das Verhalten eines
 * Gesamtzaehlers, nicht eines Programmwerts. Als Zehntel-Kilowattstunden gelesen waeren es
 * 1200 kWh Lebensverbrauch, was fuer eine Waschmaschine dieses Alters passt.
 *
 * Bestaetigt ist das nicht. Falls es sich bestaetigt, waere die Differenz zweier Staende der
 * verlaesslichere Weg zum Programmverbrauch als Feld 25 - ein Absolutzaehler kann nicht
 * versehentlich den Wert des Vorprogramms zeigen.
 *
 * ZUM WASSERFELD, WEIL DIE GESCHICHTE LEHRREICH IST
 *
 * Bis zum 28.08.2026 stand hier #40 als Wasser, gedeutet als Zehntelliter: Der Wert 953 wurde
 * zu 95,3 l, was für einen Waschgang plausibel klingt. Er stand allerdings über zehn Tage und
 * drei völlig verschiedene Programme hinweg unverändert da - Seide (36 min), Pflegeleicht
 * (162 min) und Baumwolle (214 min) meldeten alle exakt 95,3 l.
 *
 * Aufgeklärt hat es der Vergleich mit dem Cloud-Adapter während eines laufenden Programms:
 *
 *   Zeit    Feld 4   Feld 26   Feld 40   Cloud
 *   17:16        0      1593       953    ~6 l
 *   17:29        7      1593       953   ~11 l
 *   17:39       17      1593       953    16 l
 *
 * Nur #4 folgt dem Verbrauch, und zwar in ganzen Litern. #26 (15,93 bei /100) passte zufällig
 * zum Endwert und war eine verlockende Fährte - es bewegt sich aber nie. Woher #40 und #26
 * ihre Werte haben, ist weiterhin offen; sie sind jedenfalls nicht der Verbrauch dieses Laufs.
 *
 * Lehre daraus: Eine Zahl, die zufällig in der richtigen Größenordnung liegt, ist noch keine
 * Messung. Erst der Verlauf entscheidet.
 */
const ECO_LEAF = { unit: 2, attr: 6195 };
const ECO_ENERGY_IDX = 25; // Wh
const ECO_WATER_IDX = 26; // Hundertstelliter
const ECO_WATER_DIV = 200; // Teilungsfaktor Wasserfeld: Rohwert / Faktor = Liter (WCR860, Feld 21: 5 ml je Schritt)

/*
 * Das EcoFeedback, das MIELE SELBST fuehrt - DOP2-Leaf 2/1585, Feld 6.
 *
 * Was dort steht: der Energie- und Wasserverbrauch des zuletzt gelaufenen Programms und die
 * Summenzaehler - also genau die Zahlen, die die Miele-App anzeigt. Die Feldnamen stammen aus
 * MieleRESTServer (DeviceAttributesDWTDWM), ausgelesen werden sie ueber lib/datenpunkte.js.
 *
 * WARUM DER ADAPTER TROTZDEM SELBST ZAEHLT. Keines der drei Geraete dieses Haushalts kennt den
 * Leaf: XKM EK037 und EK057 antworten auf 2/1585 mit HTTP 404, bei allen dreien, auch mitten im
 * Programm. Fuer sie bleibt der Durchflusszaehler die einzige Quelle (Feld 21 des Eco-Leaf,
 * 5 ml je Impuls, gegen den Hauswasserzaehler auf 0,5 Prozent belegt).
 *
 * DIE REIHENFOLGE IST DAMIT: erst fragen, was das Geraet selbst sagt - und nur wenn es
 * schweigt, selbst zaehlen. Nicht umgekehrt: Der eigene Zaehler ist eine Hilfskonstruktion,
 * der Wert des Geraets ist die Auskunft des Herstellers.
 */
const ECO_KONTEXT_LEAF = { unit: 2, attr: 1585 };
/*
 * Feld 6 von 2/1585 traegt die Geraeteattribute, darin 6.3/6.4 Energie und Wasser des letzten
 * Programms - ausgewertet mit Einheitentyp in lib/geraetekontext.js.
 *
 * 2/391 traegt laut Namenstabelle (lib/leafnamen.js) ebenfalls einen DeviceContext und wird
 * gefragt, wenn 2/1585 nichts liefert.
 */
const KONTEXT_ERSATZ_LEAF = { unit: 2, attr: 391 };

// Sekundengenaue Zeiten aus DOP2-Leaf 2/256 (verifiziert: #7 Restzeit s, #8 Laufzeit s).
const SEC_LEAF = { unit: 2, attr: 256 };

/*
 * Betriebsstunden - DOP2-Leaf 2/119, Feld 1.
 *
 * Ein echter Lebensdauerzaehler: Am 29.08.2026 stand er bei einer WCR860 auf 6708 Stunden.
 * Anders als die Werte im Eco-Leaf faellt er nie zurueck und wird bei keinem Programmwechsel
 * genullt - er beantwortet damit die Frage, wie viel eine Maschine schon geleistet hat.
 *
 * Der Hinweis auf diesen Leaf stammt aus der Bibliothek asyncmiele (droman42/asyncmiele), die
 * ihn als HoursOfOperation fuehrt. Ihr Parser liest den Payload flach; hier kommt er als
 * Feldstruktur mit drei u32-Feldern, von denen nur das erste gefuellt ist.
 *
 * Das benachbarte Leaf 2/138 (CycleCounter, Programmzaehler) antwortet zwar, liefert bei
 * diesem Modell aber durchgehend Nullen - es wird deshalb nicht abgefragt.
 */
const HOURS_LEAF = { unit: 2, attr: 119 };
const HOURS_IDX = 1;
/** Wartezeit, bevor ein Programm als beendet gilt - gegen kurzzeitige Statusaussetzer. */
const CYCLE_END_GRACE_MS = 3 * 60000;
/**
 * Die groesste Verzoegerung, die setTimeout/setInterval verkraften (2^31-1 ms).
 *
 * Darueber feuert der Timer nicht spaeter, sondern SOFORT - siehe intervallMs.
 */
const TIMER_MAX_MS = 2147483647;
/** So viele Fehlschlaege in Folge drosseln die Feinaufzeichnung - siehe feinFehlschlag. */
const FEIN_FEHLSCHLAEGE_MAX = 5;
/** Der Anfangstakt der Feinaufzeichnung; bei Fehlschlaegen wird verdoppelt. */
const FEIN_TAKT_MS = 20000;
/** Darueber hinaus lohnt es nicht - die normale Runde laeuft ohnehin alle drei Minuten. */
const FEIN_TAKT_MAX_MS = 120000;
/**
 * Die Adresse fuer die Kontrollfrage des Leaf-Scans - siehe kontrollfrage.
 *
 * 2/1583 liegt in der Umgebung der Benutzeranfrage - dem einzigen Bereich, in dem BEIDE
 * bekannten Geraete ueberhaupt differenziert antworten: die Waschmaschine mit einem Treffer,
 * die Spuelmaschine mit 404. Beides heisst "ich gebe Auskunft".
 *
 * Zuerst stand hier 2/6196 (neben dem EcoFeedback). Das war ein Fehlgriff: Die Spuelmaschine
 * kennt den gesamten 6000er-Bereich nicht und beantwortet ihn ausnahmslos mit 500 - die
 * Kontrollfrage haette sie dauerhaft fuer ausgelastet gehalten und nie wieder gescannt. Eine
 * Kontrolladresse muss in einem Bereich liegen, den das Geraet kennt, sonst misst sie die
 * Adresse statt das Modul.
 */
const KONTROLL_ADRESSE = [2, 1583];

/*
 * Nach so vielen erfolglosen Kontrollfragen wird es trotzdem versucht.
 *
 * Die Kontrollfrage setzt voraus, dass das Geraet den Adressbereich der Kontrolladresse
 * ueberhaupt kennt - sonst antwortet es mit 500 statt mit 404, und das ist von "gerade
 * beschaeftigt" nicht zu unterscheiden. Bei der Spuelmaschine war 2/6196 aus genau diesem
 * Grund ein Fehlgriff. Ein Geraet, das die Adresse nicht kennt, wuerde also nie gescannt.
 *
 * Deshalb: Hat ein Geraet die Kontrollfrage noch NIE beantwortet und ist es eingeschaltet,
 * wird nach zehn Anlaeufen trotzdem gescannt. Der Scan schuetzt sich selbst: Jede Stoerung
 * schickt das Geraet in eine wachsende Pause (leafscan.rueckzugMs). Sobald die Kontrollfrage einmal geantwortet hat, gilt sie fuer dieses
 * Geraet und der Rueckfall entfaellt.
 */
const KONTROLLE_TAUB_MAX = 10;
const SEC_REMAINING_IDX = 7;
const SEC_ELAPSED_IDX = 8;

// DOP2 GLOBAL_USER_REQ (Steuerbefehle), Leaf 2/1583
const USER_REQ_PREFIX = Buffer.from('00100001062f00000000000100010700', 'hex');
const USER_REQ_UNIT = 2;
const USER_REQ_LEAF = 1583;
function buildUserRequest(opcode) {
    return Buffer.concat([USER_REQ_PREFIX, Buffer.from([opcode & 0xff]), Buffer.alloc(15, 0x20)]);
}

class MieleLocal extends utils.Adapter {
    constructor(options) {
        super({ ...options, name: 'miele-local' });
        this.devices = {};
        this.pollTimer = null;
        this.push = null;
        this.oauth = {}; // messageId → challenge
        this.stopping = false;

        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('message', this.onMessage.bind(this));
        this.on('unload', this.onUnload.bind(this));
        // Geraetekarten im Device-Manager (Issue #22): nur Betrieb und Alltagsbefehle, siehe
        // lib/geraetemanager.js. Haengt sich selbst an 'message' und beantwortet die dm:-Befehle.
        this.geraeteManager = new MieleGeraeteManager(this);
    }

    /**
     * Namen der Instanzobjekte nachziehen.
     *
     * instanceObjects aus der io-package.json legt der Installer nur beim ERSTEN Mal an. Bei
     * einem Update bleiben sie unveraendert - eine bestehende Installation behielte also die
     * alten, einsprachigen Namen von info, info.connection und info.discoveredDevices, und der
     * Objektexport zeigte sie weiterhin. Deshalb werden sie hier bei jedem Start abgeglichen.
     */
    async aktualisiereInstanzObjekte() {
        const t = (de, en) => namen.text(de, en, true);
        const soll = {
            info: t('Information', 'Information'),
            'info.connection': t('Gerät oder Dienst verbunden', 'Device or service connected'),
            'info.discoveredDevices': t('Gefundene Geräte (mDNS)', 'Discovered devices (mDNS)'),
        };
        for (const id of Object.keys(soll)) {
            try {
                await this.extendObjectAsync(id, { common: { name: soll[id] } });
            } catch (e) {
                this.log.debug(`Instance object ${id} not updated: ${e.message}`);
            }
        }
    }

    /**
     * Namen vorhandener EcoFeedback-Objekte abgleichen.
     *
     * Die eco-Punkte legt ensureEcoObjects an - aber nur, wenn ein Abruf gerade Werte liefert.
     * Das Eco-Leaf antwortet nur, solange das Geraet wach ist; eine ausgeschaltete Maschine
     * meldet HTTP 500. Zwischen zwei Programmen - und das sind die meisten Adapterstarts -
     * laeuft der Code also nie, und vorhandene Punkte aus frueheren Versionen behalten ihre
     * alten Namen. Geloescht werden sie bewusst nicht, weil ihre Historie erhalten bleiben
     * soll, also werden sie hier wenigstens im Namen nachgezogen.
     *
     * @param deviceId Geraete-ID
     */
    async aktualisiereEcoNamen(deviceId) {
        const german = this.config.germanNames !== false;
        /*
         * Die Definition steht in lib/objects.js - siehe ecoCommon.
         *
         * Nicht nur der Name wird nachgezogen, sondern auch Rolle und Einheit: eco.water
         * trug bis 0.3.5 value.volume, was der Repository-Pruefer beanstandet. Ein Geraet,
         * das kein EcoFeedback mehr liefert, durchlaeuft ensureEcoObjects nie - dort waere
         * die Korrektur sonst haengen geblieben.
         */
        // Fuehrte das Geraet zuletzt sein eigenes EcoFeedback, gelten dessen Namen - siehe ecoCommon.
        const quelle = await this.getStateAsync(`${deviceId}.eco.source`).catch(() => null);
        const amtlich = !!(quelle && String(quelle.val).startsWith('Appliance (lifetime'));
        const soll = objdef.ecoCommon(german, amtlich);
        for (const sub of Object.keys(soll)) {
            const id = `${deviceId}.${sub}`;
            try {
                if (!(await this.getObjectAsync(id))) {
                    continue;
                }
                await this.extendObjectAsync(id, { common: soll[sub] });
            } catch (e) {
                this.log.debug(`Eco object ${id} not updated: ${e.message}`);
            }
        }
    }

    async onReady() {
        // Deutsche Einstellungsnamen bis 0.3.44 einmalig auf die englischen umziehen. Das Schreiben
        // des Instanzobjekts startet den Adapter neu - danach laeuft er mit den neuen Namen.
        if (ids.konfigUmzug(this.config).geaendert) {
            const obj = await this.getForeignObjectAsync(`system.adapter.${this.namespace}`);
            if (obj) {
                obj.native = ids.konfigUmzug(obj.native).native;
                this.log.info(
                    'Settings were renamed to English keys (e.g. "sammlerAktiv" became "collectorActive"); the adapter restarts once.',
                );
                await this.setForeignObjectAsync(obj._id, obj);
                return;
            }
        }
        await this.aktualisiereInstanzObjekte();
        await this.setStateAsync('info.connection', { val: false, ack: true });

        // Zeitdienst zuerst: Er braucht keinen GroupKey und soll auch ohne Anmeldung laufen.
        await this.zeitdienstStarten();

        const groupId = this.config.groupId;
        const groupKey = this.config.groupKey;
        if (!groupId || !groupKey) {
            this.log.warn('No credentials found. Please sign in via the instance configuration to obtain a GroupKey.');
            await this.unerreichbareMarkieren();
            return;
        }
        try {
            this.mc = new MieleCrypto(groupId, groupKey);
        } catch (e) {
            this.log.error(`Invalid GroupKey: ${e.message}`);
            await this.unerreichbareMarkieren();
            return;
        }

        // Geräte ermitteln: Auto-Discovery und/oder manuelle IP-Liste
        await this.discoverDevices();

        await this.unerreichbareMarkieren();

        if (!Object.keys(this.devices).length) {
            this.log.warn(
                'No Miele devices found (neither via mDNS nor manually configured). If the appliances are in ' +
                    'another subnet/VLAN, behind a firewall or multicast is blocked (e.g. Docker bridge network), ' +
                    "enter their IP addresses on the 'Appliances' tab.",
            );
        } else {
            await this.setStateAsync('info.connection', { val: true, ack: true });
        }

        // Periodisches Re-Discovery im Hintergrund (z. B. für Geräte, die aus dem Standby aufwachen)
        /*
         * Auch ohne mDNS, sobald IPs von Hand eingetragen sind und der IP-Rueckfall an ist.
         *
         * Bis 0.3.46 hing die ganze Hintergrundsuche an autoDiscover. Genau dort, wo der
         * Rueckfall gebraucht wird - Docker-Bridge, mDNS aus, IPs von Hand -, lief er deshalb
         * nur ein einziges Mal beim Start. Ein Geraet, das danach die Adresse wechselte oder
         * beim Start nicht erreichbar war, kam bis zum naechsten Neustart nicht zurueck.
         */
        const handIps = (this.config.devices || []).some(e => (typeof e === 'string' ? e : e && e.ip));
        if (this.config.autoDiscover !== false || (this.config.ipFallbackScan !== false && handIps)) {
            const discInterval = MieleLocal.intervallMs(this.config.autoDiscoverInterval, 10, 1, 60000);
            this.schleife('discoveryTimer', () => this.discoverDevices(), discInterval);
        }

        // Erst Altlasten schliessen, dann abonnieren - siehe lib/befehle.js offeneSchliessen().
        await befehle.offeneSchliessen(this);
        await this.subscribeStatesAsync('*.control.*');

        // Push-Listener + Enrollment
        if (this.config.usePush) {
            this.startPush();
            if (this.push) {
                await this.enrollAll();
                // Subscriptions laufen ab → periodisch erneuern
                this.schleife('enrollTimer', () => this.enrollAll(), 4 * 60 * 1000);
            }
        }

        // Polling starten
        this.schedulePoll(true);

        // EcoFeedback (Energie/Wasser) per DOP2 – langsameres, separates Intervall
        if (this.config.ecoFeedback !== false) {
            this.pollEco();
            this.schleife('ecoTimer', () => this.pollEco(), MieleLocal.intervallMs(this.config.ecoInterval, 60, 10));
        }

        // Betriebsstunden: einmal beim Start, danach stuendlich - siehe pollHours().
        this.pollHours();
        this.schleife('hoursTimer', () => this.pollHours(), 60 * 60 * 1000);

        // Geraeteuhr auf Ortszeit halten (Standard aus): beim Start und danach stuendlich.
        if (this.config.keepDeviceClock) {
            this.geraeteuhrenPruefen().catch(e => this.log.debug(`Device clock: ${e.message}`));
            this.schleife('uhrTimer', () => this.geraeteuhrenPruefen(), 60 * 60 * 1000);
        }

        /*
         * Den Werteverlauf der gefundenen Leafs mitschreiben.
         *
         * Alle drei Minuten, und nur bei Geraeten, die gerade etwas tun - siehe
         * leafVerlaufSchreiben. Waehrend eines Waschgangs entsteht so die Spur, an der sich
         * ablesen laesst, welches Feld welchen Verbrauch traegt; im Standby waere es dieselbe
         * Zahl in Endlosschleife.
         */
        this.schleife('verlaufTimer', () => this.leafVerlaufRunde(), 3 * 60 * 1000);

        /*
         * Eine laufende Feinaufzeichnung nach einem Neustart fortsetzen.
         *
         * Der Timer dafuer entsteht in onStateChange - und den ruft niemand auf, wenn der
         * Adapter neu startet: Der Datenpunkt steht dann zwar noch auf seiner Leaf-Adresse,
         * gelesen wird aber nichts mehr. Am 06.09.2026 waehrend eines Waschgangs passiert,
         * ausgeloest von einer Konfigurationsaenderung, die den Adapter neu startete. Die
         * Aufzeichnung schwieg still weiter - im Log stand nichts, und der Datenpunkt sah
         * unveraendert richtig aus.
         */
        this.feinFortsetzen().catch(() => {});

        /*
         * Einen laufenden Leaf-Scan nach einem Neustart fortsetzen.
         *
         * Dieselbe Falle wie bei der Feinaufzeichnung, nur laenger unbemerkt: Der Dauerlauf
         * ist eine Schleife im Speicher, der Schalter `sammlung.leafScan` ein Datenpunkt auf
         * der Platte. Ein Neustart nimmt die Schleife mit und laesst den Schalter stehen -
         * der Scan liest sich danach als "laeuft", fragt aber nie wieder etwas.
         *
         * Am 06.09.2026 an der Spuelmaschine passiert: Der Scan kam ueber vier von 882
         * Adressen nicht hinaus, weil eine Konfigurationsaenderung (ein eingetragener
         * Energiezaehler) die Instanz neu startete. Im Log stand nichts, der Schalter stand
         * auf true, und der Fortschritt bewegte sich vierzehn Stunden lang nicht.
         */
        this.scanFortsetzen().catch(() => {});

        // Sekundengenaue Rest-/Laufzeit per DOP2 2/256 – schneller 10s-Poll
        if (this.config.secondsTime !== false) {
            this.pollSeconds();
            this.schleife(
                'secTimer',
                () => this.pollSeconds(),
                MieleLocal.intervallMs(this.config.secondsInterval, 30, 5),
            );
        }
    }

    async discoverDevices() {
        const groupId = this.config.groupId;
        if (!groupId || !this.mc) {
            return;
        }
        const found = [];
        const seenIp = new Set();
        if (this.config.autoDiscover !== false) {
            try {
                const list = await discover(6000, m => this.log.debug(m), this);
                for (const d of list) {
                    if (d.txt.group && d.txt.group.toUpperCase() !== groupId.toUpperCase()) {
                        continue;
                    }
                    found.push({ ip: d.ip, techType: d.techType, deviceType: Number(d.txt.devicetype) });
                    seenIp.add(d.ip);
                }
            } catch (e) {
                this.log.debug(`mDNS background discovery failed: ${e.message}`);
            }
        }
        const konfigurierte = [];
        for (const entry of this.config.devices || []) {
            const ip = typeof entry === 'string' ? entry : entry && entry.ip;
            if (ip && !seenIp.has(ip)) {
                found.push({ ip, techType: '', deviceType: null });
                seenIp.add(ip);
                konfigurierte.push(ip);
            }
        }

        /*
         * Ein konfiguriertes Geraet antwortet nicht - hat es die IP gewechselt?
         *
         * Die Geraete haengen am DHCP. Ohne feste Zuordnung im Router bekommt eines nach einem
         * Stromausfall oder langem Standby eine andere Adresse und ist damit verschwunden,
         * obwohl es eingeschaltet nebenan steht. Erst dann - und nur dann - wird das Subnetz
         * abgeklopft; im Normalbetrieb passiert hier nichts.
         *
         * Die Zuordnung danach macht nicht die IP, sondern die Seriennummer: initDevice() liest
         * sie signiert aus und legt das Geraet unter derselben ID wieder an. Objekte, Verlauf
         * und Statistik bleiben also dieselben, nur die Adresse ist neu.
         */
        if (this.config.ipFallbackScan !== false && konfigurierte.length) {
            // Nur nachsehen, wo die Abfrage gerade scheitert oder noch nie geklappt hat - ein
            // laufendes Geraet bekommt keine zusaetzliche Anfrage (das Modul bedient nur eine
            // Verbindung gleichzeitig).
            const kandidaten = konfigurierte.filter(ip => {
                if (this.alteIps && this.alteIps.has(ip)) {
                    return false; // Geraet laeuft schon unter seiner neuen Adresse
                }
                const d = Object.values(this.devices).find(x => x.ip === ip);
                return !d || d.erreichbar === false;
            });
            const erreichbar = await Promise.all(kandidaten.map(ip => istMiele(ip, 1500)));
            const vermisst = kandidaten.filter((_, i) => !erreichbar[i]);
            /*
             * Hoechstens alle 30 Minuten (mit Verlaengerung, siehe unten).
             *
             * Ist ein Geraet schlicht ausgeschaltet - der Backofen ist es die meiste Zeit -,
             * bleibt es "vermisst", und ohne diese Sperre liefe bei jedem Discovery-Lauf ein
             * Subnetz-Scan, der nichts Neues findet.
             */
            /*
             * Findet ein Scan nichts Neues, verdoppelt sich die Pause bis auf vier Stunden.
             *
             * Ein Geraet, das nach einem WLAN-Ausfall einfach nicht zurueckkommt (Waschmaschine,
             * 16.10.2026), wuerde sonst die ganze Nacht alle 30 Minuten 254 Adressen abklopfen
             * und zwei Logzeilen schreiben. Sobald alle wieder antworten oder eine neue Adresse
             * auftaucht, gilt wieder die kurze Pause.
             */
            const pauseMs = this.scanPauseMs || 30 * 60 * 1000;
            if (!vermisst.length) {
                this.scanPauseMs = 30 * 60 * 1000;
            }
            const seitLetztem = Date.now() - (this.letzterScan || 0);
            if (vermisst.length && seitLetztem < pauseMs) {
                this.log.debug(
                    `${vermisst.length} device(s) not reachable, last subnet scan ` +
                        `${Math.round(seitLetztem / 60000)} min ago - waiting`,
                );
            } else if (vermisst.length) {
                this.letzterScan = Date.now();
                this.log.info(
                    `${vermisst.length} configured device(s) not responding ` +
                        `(${vermisst.join(', ')}) - searching the subnet for the new address`,
                );
                // Jedes Subnetz, in dem ein Geraet fehlt - nicht nur das der ersten Adresse.
                const imNetz = [];
                for (const vorlage of subnetzVorlagen(vermisst)) {
                    imNetz.push(...(await scanSubnet(vorlage, m => this.log.info(m))));
                }
                let neue = 0;
                for (const ip of imNetz) {
                    if (!seenIp.has(ip)) {
                        found.push({ ip, techType: '', deviceType: null });
                        seenIp.add(ip);
                        neue++;
                        this.log.info(`New address found: ${ip}`);
                    }
                }
                this.scanPauseMs = neue ? 30 * 60 * 1000 : Math.min(4 * 60 * 60 * 1000, pauseMs * 2);
                if (!neue) {
                    this.log.info(`No new address found - next subnet search in ${this.scanPauseMs / 60000} min`);
                }
            }
        }

        if (found.length) {
            await this.setStateAsync('info.discoveredDevices', { val: JSON.stringify(found), ack: true });
        }

        for (const f of found) {
            const alreadyKnown =
                Object.values(this.devices).some(d => d.ip === f.ip) || (this.alteIps && this.alteIps.has(f.ip));
            if (!alreadyKnown) {
                try {
                    await this.initDevice(f);
                    if (this.config.usePush && this.push) {
                        await this.enrollAll();
                    }
                } catch (e) {
                    this.log.debug(`Device at ${f.ip} could not be initialized: ${e.message}`);
                }
            }
        }
    }

    /**
     * Gerät initialisieren: Route (Seriennr.) ermitteln, Objektbaum anlegen, Ident lesen.
     *
     * @param f gefundenes Geraet aus der Konfiguration oder Suche
     */
    async initDevice(f) {
        // 20 s statt 8: die Module antworten meist in 25 ms, waehrend eines laufenden Programms
        // aber auch mal erst nach 5-7 s. Mit dem knappen Zeitfenster fiel jede zehnte Abfrage aus,
        // obwohl das Geraet erreichbar war. Anfragen laufen ohnehin nacheinander (siehe api.js),
        // eine langsame Antwort blockiert also nichts ausser der eigenen Warteschlange.
        const api = new MieleDeviceApi(f.ip, this.mc, { timeout: 20000 });
        // Seriennummer(n) über signiertes /Devices/ ermitteln. Mehrere Versuche, weil ein
        // beschaeftigtes Geraet die erste Anfrage schon mal verfallen laesst - ohne
        // Wiederholung fiele es bis zur naechsten Hintergrundsuche komplett aus der Abfrage.
        let list = null;
        let letzterFehler = null;
        for (let versuch = 1; versuch <= 3; versuch++) {
            try {
                list = await api.get('Devices/');
                break;
            } catch (e) {
                letzterFehler = e;
                this.log.debug(`Device at ${f.ip}: attempt ${versuch}/3 failed (${e.message})`);
                if (versuch < 3) {
                    await new Promise(r => this.setTimeout(r, 2000));
                }
            }
        }
        if (!list) {
            throw letzterFehler || new Error('no answer');
        }
        const routes = Object.keys(list || {});
        if (!routes.length) {
            throw new Error('no device route found');
        }

        for (const route of routes) {
            const deviceId = route.replace(/[^a-zA-Z0-9_-]/g, '_'); // Objekt-ID = sanitierte Seriennummer
            let ident = null;
            try {
                ident = await api.getIdent(route);
            } catch (e) {
                this.log.debug(`Could not read Ident for ${route}: ${e.message}`);
            }
            const deviceType = ident ? Number(ident.DeviceType) : f.deviceType;
            const techType = ident ? objdef.pathGet(ident, ['DeviceIdentLabel', 'TechType']) : f.techType;

            await this.createDeviceTree(deviceId, techType, deviceType);
            // Vor allem anderen: was aus 0.3.37 noch unter deutschen IDs liegt, umziehen.
            await this.idsUmziehen(deviceId);

            const vorher = this.devices[deviceId];
            if (vorher && vorher.ip !== f.ip) {
                // Gefunden ueber den IP-Rueckfall: dieselbe Seriennummer unter neuer Adresse.
                this.alteIps = this.alteIps || new Set();
                this.alteIps.add(vorher.ip);
                this.log.info(
                    `${deviceId}: now at ${f.ip} (was ${vorher.ip}) - please update the IP on the 'Appliances' tab`,
                );
            }
            const protocolVersion = ident ? Number(ident.ProtocolVersion) : null;
            this.devices[deviceId] = { ip: f.ip, route, deviceType, protocolVersion, api, active: false };
            /*
             * Die Sammlungsobjekte schon beim Verbinden anlegen, nicht erst am Zyklusende.
             *
             * Sonst gibt es den Schalter fuer den Leaf-Scan erst, nachdem einmal ein
             * Programm gelaufen ist - und genau davor moechte man ihn druecken, um den
             * Leerlauf-Stand aufzunehmen.
             */
            if (this.config.collectorActive) {
                await this.ensureSammlungObjects(deviceId).catch(e =>
                    this.log.debug(`${deviceId}: collection objects - ${e.message}`),
                );
            }
            await this.setStateAsync(`${deviceId}.info.connected`, { val: true, ack: true });
            if (ident) {
                await this.applyIdent(deviceId, ident);
            }
            const cat = objdef.deviceCategory(deviceType);
            this.log.info(
                `Device detected: ${cat ? `${cat} - ` : ''}${objdef.modellKurz(techType) || 'unknown'} (${deviceId}) @ ${f.ip}`,
            );
        }
    }

    /**
     * Die Datenpunkte aus 0.3.37 an ihre neuen, englischen IDs bringen.
     *
     * WARUM UMBENANNT WURDE. Der Adapter benannte seine Objekte durchgaengig englisch, bis auf
     * den Kanal "sammlung" und vier Namen im Kanal "history" - zusammen 57 von 446. Der
     * Pruefer des Aufnahmeantrags hielt sie deshalb fuer von Hand angelegte Skript-Objekte
     * und verlangte eine Erklaerung oder einen sauberen Abzug. Die Erklaerung waere gewesen:
     * "das ist historisch gewachsen". Das ist kein guter Grund, einen Baum halb in einer und
     * halb in einer anderen Sprache zu fuehren.
     *
     * WARUM UMZIEHEN UND NICHT NEU ANLEGEN. Ein blosses Umbenennen liesse die alten Objekte
     * samt ihren Werten stehen - in der Anlage des Betreibers liegen dort 67 gesammelte
     * Datensaetze, der Leaf-Scan aus 882 geprueften Adressen und die Verlaufsaufzeichnung.
     * Das ist wochenlange Sammelarbeit, die kein Neustart wiederbeschafft. Deshalb wandert
     * jeder Wert mit, und erst danach faellt der alte Punkt weg.
     *
     * WAS MIT DER HISTORIE PASSIERT. Sie haengt am Objekt und zieht nicht mit um. Betroffen
     * sind nur die vier Zahlen im Kanal "history"; die Sammlung selbst ist Text und wird nicht
     * historisiert. Wer die alten Reihen braucht, findet sie im History-Adapter unter der
     * alten ID - der Datenpunkt ist weg, die aufgezeichneten Werte sind es nicht.
     *
     * EINMAL, UND DANN NIE WIEDER. Gibt es den alten Punkt nicht, passiert nichts. Eine frisch
     * aufgesetzte Anlage laeuft hier ohne einen einzigen Schreibvorgang durch.
     *
     * @param deviceId Geraete-ID
     */
    async idsUmziehen(deviceId) {
        let umgezogen = 0;
        for (const { alt, neu } of ids.umzuege(deviceId)) {
            let altesObjekt;
            try {
                altesObjekt = await this.getObjectAsync(alt);
            } catch {
                continue;
            }
            if (!altesObjekt) {
                continue;
            }
            try {
                /*
                 * Der Wert zuerst, das Loeschen zuletzt.
                 *
                 * Bricht der Adapter mittendrin ab, steht der Wert an beiden Orten - laestig,
                 * aber harmlos, und der naechste Start raeumt auf. Andersherum waere er weg.
                 */
                const wert = await this.getStateAsync(alt);
                await this.extendObjectAsync(neu, {
                    type: altesObjekt.type,
                    common: altesObjekt.common,
                    native: altesObjekt.native || {},
                });
                if (wert && wert.val !== null && wert.val !== undefined) {
                    await this.setStateAsync(neu, { val: wert.val, ack: true });
                }
                await this.delObjectAsync(alt);
                umgezogen++;
            } catch (e) {
                this.log.warn(`${deviceId}: could not move ${alt} to ${neu} - ${e.message}`);
            }
        }
        if (!umgezogen) {
            return;
        }
        // Der leere alte Kanal zuletzt - er faellt nur weg, wenn auch sein Inhalt weg ist.
        try {
            await this.delObjectAsync(ids.alterKanal(deviceId));
        } catch {
            /* war nie da oder traegt noch etwas */
        }
        this.log.info(
            `${deviceId}: moved ${umgezogen} states to English IDs ` +
                '("sammlung" became "collection", "eco.quelle" became "eco.source"). The old states are removed; ' +
                'recorded history stays in the history adapter under the old ID.',
        );
    }

    async createDeviceTree(deviceId, techType, deviceType) {
        const cat = objdef.deviceCategory(deviceType);
        // Kategorie uebersetzt, Modell und Seriennummer unveraendert - siehe names.geraeteName.
        const label = namen.geraeteName(cat, techType, deviceId);
        await this.extendObjectAsync(deviceId, {
            type: 'device',
            common: { name: label },
            native: { serial: deviceId },
        });
        // Vorhandene EcoFeedback-Punkte im Namen nachziehen, auch wenn das Geraet sie nicht
        // mehr liefert - sonst bleiben sie fuer immer einsprachig.
        await this.aktualisiereEcoNamen(deviceId);

        /*
         * Verlauf und Statistik abgleichen, sofern sie schon existieren.
         *
         * Beide werden sonst erst angelegt, wenn ein Programm einen Zyklus abschliesst. Stehen
         * die Geraete - der Normalfall zwischen zwei Waschgaengen -, laeuft der Code nie, und
         * Aenderungen an Namen, Rollen oder Einheiten erreichen bestehende Installationen
         * nicht. Beim Wechsel von value.volume auf value blieben so 49 Objekte auf der alten,
         * vom Repository beanstandeten Rolle stehen.
         *
         * Angelegt wird hier nichts Neues: Nur wo der Kanal schon da ist, wird er aufgefrischt.
         */
        for (const [kanal, auffrischen] of [
            ['history', 'ensureHistoryObjects'],
            ['stats', 'ensureStatsObjects'],
        ]) {
            try {
                if (await this.getObjectAsync(`${deviceId}.${kanal}`)) {
                    await this[auffrischen](deviceId);
                }
            } catch (e) {
                this.log.debug(`${deviceId}.${kanal} not refreshed: ${e.message}`);
            }
        }
        // Kanäle
        for (const ch of ['info', 'state']) {
            // extendObject statt setObjectNotExists: Bestehende Installationen behalten sonst
            // ihre alten, einsprachigen Kanalnamen - genau die, die der Repository-Check
            // beanstandet hat.
            await this.extendObjectAsync(`${deviceId}.${ch}`, {
                type: 'channel',
                common: {
                    name:
                        ch === 'info'
                            ? namen.text('Information', 'Information', true)
                            : namen.text('Zustand', 'State', true),
                },
                native: {},
            });
        }
        const german = this.config.germanNames !== false;
        // Ident-States (extendObject → Namen aktualisieren sich beim Umschalten der Sprache)
        for (const f of objdef.IDENT_FIELDS) {
            await this.extendObjectAsync(`${deviceId}.info.${f.sub}`, {
                type: 'state',
                common: {
                    name: objdef.nameFor('info', f.sub, f.name, german),
                    role: f.role,
                    type: f.type,
                    read: true,
                    write: false,
                    def: f.def !== undefined ? f.def : f.type === 'number' ? 0 : f.type === 'boolean' ? false : '',
                },
                native: {},
            });
        }
        // State-States (gerätespezifische Felder nur beim passenden Gerätetyp, siehe fieldAllowed)
        for (const key of Object.keys(objdef.STATE_FIELDS)) {
            if (!objdef.fieldAllowed(key, deviceType)) {
                continue;
            }
            for (const s of objdef.STATE_FIELDS[key].states) {
                if (!objdef.stateAllowed(s.sub, deviceType)) {
                    continue;
                }
                const common = {
                    name: objdef.nameFor('state', s.sub, s.name, german),
                    role: s.role,
                    type: s.type,
                    unit: s.unit,
                    read: true,
                    write: false,
                    def: s.def !== undefined ? s.def : s.type === 'number' ? 0 : s.type === 'boolean' ? false : '',
                };
                // Klartext direkt am Rohwert: Der Objektbrowser und VIS zeigen dann "In Betrieb"
                // statt 5, ohne dass man den *Text-Datenpunkt danebenlegen muss. Die gibt es
                // weiterhin - bestehende Aufbauten haengen daran.
                const liste = objdef.zustandsTexte(s.sub, deviceType, german, this.textSprache());
                if (liste) {
                    common.states = liste;
                }
                const eigene = namen.beschreibung(`state.${s.sub}`, german);
                if (eigene) {
                    common.desc = eigene;
                }
                await this.extendObjectAsync(`${deviceId}.state.${s.sub}`, {
                    type: 'state',
                    common,
                    native: {},
                });
            }
        }
        // Steuer-States (nur wenn erlaubt)
        if (this.config.allowControl) {
            await this.extendObjectAsync(`${deviceId}.control`, {
                type: 'channel',
                common: { name: namen.text('Steuerung', 'Control', true) },
                native: {},
            });
            for (const c of objdef.CONTROL_STATES) {
                const common = {
                    name: objdef.nameFor('control', c.sub, c.name, german),
                    role: c.role,
                    type: 'boolean',
                    read: false,
                    write: true,
                    def: c.def !== undefined ? c.def : false,
                };
                // Was der Knopf tut und woran er scheitern kann - im Objektbrowser steht
                // sonst nur "Start program".
                const desc = namen.beschreibung(`control.${c.sub}`, german);
                if (desc) {
                    common.desc = desc;
                }
                await this.extendObjectAsync(`${deviceId}.control.${c.sub}`, {
                    type: 'state',
                    common,
                    native: { opcode: c.opcode },
                });
            }
            // Welche Befehle gerade sinnvoll sind - die Geraetekarten haengen ihre Knoepfe daran.
            for (const a of objdef.ANGEBOT_STATES) {
                const common = {
                    name: objdef.nameFor('control', a.sub, a.name, german),
                    role: 'indicator',
                    type: 'boolean',
                    read: true,
                    write: false,
                    def: false,
                };
                const desc = namen.beschreibung(`control.${a.sub}`, german);
                if (desc) {
                    common.desc = desc;
                }
                await this.extendObjectAsync(`${deviceId}.control.${a.sub}`, { type: 'state', common, native: {} });
            }
        }
    }

    /**
     * Geraete aus dem Objektbaum, die beim Start nicht gefunden wurden: nicht verbunden, keine
     * Knoepfe (seit 0.5.2). Ohne das blieb nach einem Absturz info.connected auf true, und nach
     * jedem Neustart standen die control.can*-Werte vom letzten Lauf - die Karte zeigte dann
     * "nicht verbunden" und trotzdem den Ein-Knopf. Taucht das Geraet spaeter auf, rechnet die
     * erste Abfrage beides neu aus.
     */
    async unerreichbareMarkieren() {
        let geraete;
        try {
            geraete = await this.getDevicesAsync();
        } catch (e) {
            this.log.debug(`Device list not readable: ${e.message}`);
            return;
        }
        for (const g of geraete || []) {
            const deviceId = String(g._id).slice(this.namespace.length + 1);
            if (!deviceId || deviceId.includes('.') || (this.devices && this.devices[deviceId])) {
                continue;
            }
            if (await this.getObjectAsync(`${deviceId}.info.connected`)) {
                await this.setStateChangedAsync(`${deviceId}.info.connected`, { val: false, ack: true });
            }
            await angebotLeeren(this, deviceId);
        }
    }

    /**
     * control.can<Befehl> neu ausrechnen (seit 0.5.0).
     *
     * Aus Status, MobileStart-Freigabe, Erreichbarkeit und Geraeteart (lib/geraetemanager.js
     * angebot). Geschrieben wird nur, was sich aendert - der Wert wandert sonst bei jeder Abfrage
     * in die Historie.
     *
     * @param {string} deviceId Geraete-ID
     * @param {boolean} [verbunden] Erreichbarkeit, wenn sie der Aufrufer gerade kennt
     */
    async angebotAktualisieren(deviceId, verbunden) {
        if (!this.config.allowControl) {
            return;
        }
        const dev = this.devices && this.devices[deviceId];
        const lies = async sub => ((await this.getStateAsync(`${deviceId}.${sub}`)) || {}).val;
        const z = {
            deviceType: dev && dev.deviceType != null ? Number(dev.deviceType) : Number(await lies('info.deviceType')),
            status: await lies('state.status'),
            mobileStart: !!(await lies('state.mobileStart')),
            verbunden: verbunden !== undefined ? verbunden : !!(await lies('info.connected')),
            licht: await lies('state.light'),
        };
        const jetzt = angebot(z);
        for (const a of objdef.ANGEBOT_STATES) {
            await this.setStateChangedAsync(`${deviceId}.control.${a.sub}`, {
                val: jetzt.includes(a.befehl),
                ack: true,
            });
        }
    }

    async applyIdent(deviceId, ident) {
        let xkmType;
        for (const f of objdef.IDENT_FIELDS) {
            // "connected" und "localControl" stehen in derselben Liste, damit die Objekte angelegt
            // werden, stammen aber nicht direkt aus dem Ident-Datensatz und haben deshalb keinen
            // Pfad. Ohne diese Zeile wirft pathGet "path is not iterable" - und weil das die erste
            // Runde ist, blieben ALLE Gerätedaten leer: Modell, Seriennummer, Firmware.
            if (!f.path) {
                continue;
            }
            const val = objdef.pathGet(ident, f.path);
            if (val !== undefined) {
                await this.setStateAsync(`${deviceId}.info.${f.sub}`, {
                    val: f.type === 'number' ? Number(val) : String(val),
                    ack: true,
                });
                // Fuer kurze Protokollzeilen ohne Seriennummer - siehe kennung().
                if (f.sub === 'techType' && this.devices && this.devices[deviceId] && val) {
                    this.devices[deviceId].techType = String(val);
                }
                if (f.sub === 'xkmType' && val) {
                    xkmType = String(val);
                }
            }
        }
        // Abgeleiteter Datenpunkt: zeigt sofort, ob das Modul lokal steuerbar ist (EK057S) oder
        // read-only (EK057-Klasse, 404 auf jeden Schreibbefehl) - siehe localControlSetzen.
        await this.localControlSetzen(deviceId, xkmType);
    }

    /**
     * info.localControl schreiben: aus dem Modultyp, ersatzweise aus einem vollstaendigen
     * Leaf-Scan ohne eine einzige Antwort (siehe objects.localControl).
     *
     * @param {string} deviceId Geraete-ID
     * @param {string} [xkmType] eben gelesener Modultyp; fehlt er, gilt info.xkmType
     */
    async localControlSetzen(deviceId, xkmType) {
        try {
            if (!xkmType) {
                const gemerkt = await this.getStateAsync(`${deviceId}.info.xkmType`);
                xkmType = gemerkt && gemerkt.val ? String(gemerkt.val) : '';
            }
            let scan = null;
            const roh = await this.getStateAsync(ids.s(deviceId, 'scanJson'));
            if (roh && roh.val) {
                try {
                    const bisher = JSON.parse(String(roh.val)) || {};
                    // Bestaetigte Absagen (404/101): nur sie belegen, dass das Modul DOP2 ablehnt -
                    // Stoerungen und Ueberlast allein beweisen nichts.
                    const absagen = Object.values(bisher).filter(x => leafscan.bestaetigungen(x) > 0).length;
                    scan = { ...leafscan.fortschritt(bisher), absagen };
                } catch {
                    scan = null;
                }
            }
            await this.setStateChangedAsync(`${deviceId}.info.localControl`, {
                val: objdef.localControl(xkmType, scan),
                ack: true,
            });
        } catch (e) {
            this.log.debug(`${this.kennung(deviceId)}: localControl not updated - ${e.message}`);
        }
    }

    /**
     * Ein Geraet im Protokoll benennen, ohne die Seriennummer auszuschreiben.
     *
     * Debug-Zeilen landen in Forenbeitraegen und Fehlerberichten. Die Seriennummer identifiziert
     * ein einzelnes Geraet; fuer die Zuordnung im eigenen Protokoll reichen Modell und die
     * letzten vier Stellen ("WCR860 …3556").
     *
     * @param {string} deviceId Geraete-ID (Seriennummer)
     * @returns {string} kurze Kennung
     */
    kennung(deviceId) {
        const dev = this.devices && this.devices[deviceId];
        // modellKurz: manche Geraete haengen die Fabrikationsnummer an TechType an (TE100CWP).
        const modell = (dev && objdef.modellKurz(dev.techType)) || 'appliance';
        return `${modell} …${String(deviceId).slice(-4)}`;
    }

    /** /State-Objekt in ioBroker-States übernehmen. */
    /**
     * Zustaende, aus denen ein Geraet nicht von einer Abfrage zur naechsten in "Aus" springt:
     * in Betrieb, Pause, Programm unterbrochen. Dazwischen liegt immer "Programm beendet" (7).
     */
    static get LAEUFT() {
        return [5, 6, 9];
    }

    /**
     * Faengt den unmoeglichen Sprung "laeuft" -> "Aus" ab.
     *
     * Beobachtet am 23.08.2026 an der laufenden Waschmaschine: Nach einem Verbindungsabriss
     * ("read ECONNRESET") liefert das XKM-Modul im naechsten Versuch eine formal gueltige
     * Antwort mit Status 1 (Aus) und elapsedTime 0 - die Maschine wusch dabei weiter, und die
     * naechste Abfrage 30 s spaeter meldete wieder Status 5. Der Aussetzer ist nicht harmlos:
     * nachgeschaltete Skripte werten ihn als Programmende und setzen ihre Zykluszaehlung
     * zurueck (der Stromzaehler-Startwert sprang dadurch mitten im Waschgang auf den aktuellen
     * Stand, aus rund 100 Wh wurden 10).
     *
     * Deshalb: Ein solcher Sprung wird beim ersten Mal verworfen. Bestaetigt ihn die naechste
     * Abfrage, wird er uebernommen - ein echtes Abschalten kommt damit hoechstens einen
     * Abfragetakt spaeter an.
     */
    /**
     * So lange wird ein "Aus" hoechstens verworfen. Danach gilt es, auch wenn noch Restzeit
     * gemeldet war - sonst haenge die Anzeige fest, wenn jemand das Geraet mitten im Programm
     * am Schalter ausmacht.
     */
    static get AUS_VERDACHT_MAX_MS() {
        return 5 * 60 * 1000;
    }

    async statusPlausibel(deviceId, neu) {
        this._statusVerdacht = this._statusVerdacht || {};
        if (neu !== 1) {
            delete this._statusVerdacht[deviceId];
            return true;
        }
        const vorher = ((await this.getStateAsync(`${deviceId}.state.status`)) || {}).val;
        if (!MieleLocal.LAEUFT.includes(vorher)) {
            return true;
        }

        // Ein echtes Programmende laeuft ueber Status 7 und eine abgelaufene Restzeit. Meldet das
        // Geraet mitten im Programm "Aus", waehrend noch Zeit uebrig ist, glaubt der Adapter das
        // nicht sofort - am 23.08.2026 kam das an der laufenden Waschmaschine mehrfach je Stunde
        // vor, teils auch zweimal hintereinander (Shelly mass dabei 2200 W Heizleistung).
        // remainingMinutes, NICHT remainingSeconds: letzteres ist nur die Sekundenkomponente der
        // Anzeige (bei "2:01" steht dort 0), nicht die Gesamtrestzeit.
        const restMin = ((await this.getStateAsync(`${deviceId}.state.remainingMinutes`)) || {}).val || 0;
        const seit = this._statusVerdacht[deviceId] || Date.now();
        this._statusVerdacht[deviceId] = seit;
        const verstrichen = Date.now() - seit;
        if (restMin > 2 && verstrichen < MieleLocal.AUS_VERDACHT_MAX_MS) {
            this.log.info(
                `${deviceId}: status ${vorher} (running) -> 1 (off) with ${restMin} min ` +
                    `remaining - ignored (for ${Math.round(verstrichen / 1000)} s)`,
            );
            return false;
        }
        delete this._statusVerdacht[deviceId];
        if (restMin > 2) {
            this.log.warn(
                `${deviceId}: reports "off" for ${Math.round(verstrichen / 1000)} s although ` +
                    `${restMin} min were still remaining - accepting it now`,
            );
        }
        return true;
    }

    /**
     * Sprache der *Text-Datenpunkte (Option `textLanguage`).
     *
     * Leer oder unbekannt heisst: wie bisher Deutsch oder Englisch nach `germanNames`.
     *
     * @returns {string|undefined} eine der elf ioBroker-Sprachen oder undefined
     */
    textSprache() {
        const sp = this.config.textLanguage;
        return sp && namen.SPRACHEN.includes(sp) ? sp : undefined;
    }

    async applyState(deviceId, state) {
        const dev = this.devices[deviceId];
        const ctx = {
            deviceType: dev ? dev.deviceType : null,
            german: this.config.germanNames !== false,
            sprache: this.textSprache(),
        };
        // Unmoegliche Sprünge nach "Aus" gar nicht erst in die Datenpunkte lassen - sonst
        // schreiben Status, Restzeit und Laufzeit gemeinsam Unsinn (siehe statusPlausibel).
        if ('Status' in state && !(await this.statusPlausibel(deviceId, state.Status))) {
            return;
        }
        // Restzeit eines ausgeschalteten/fertigen Geraets ist ein Ueberbleibsel - siehe
        // objects.restzeitBereinigen. Vor dem Dekodieren, damit auch das Programmende stimmt.
        state = objdef.restzeitBereinigen(state);
        // Steht die Restzeit im laufenden Programm still, rechnet der Adapter sie hoch - siehe
        // lib/restzeit.js. Ebenfalls vor dem Dekodieren: Programmende und Fortschritt folgen dann.
        state = await this.restzeitSchaetzen(deviceId, state);
        // Fuer die Einschalt-Erkennung: was stand vorher da?
        const statusVorher =
            'Status' in state ? ((await this.getStateAsync(`${deviceId}.state.status`)) || {}).val : null;
        let statusVal = null;
        for (const [key, def] of Object.entries(objdef.STATE_FIELDS)) {
            if (!(key in state)) {
                continue;
            }
            if (!objdef.fieldAllowed(key, ctx.deviceType)) {
                continue;
            }
            const pairs = def.decode(state[key], ctx);
            for (const p of pairs) {
                // Liefert das Gerät nichts (Temperatur-Sentinel, abgeschaltete Zone), wird der
                // Datenpunkt NICHT beschrieben. Frueher stand dann null drin - der
                // Objektstruktur-Pruefer des ioBroker-Repos beanstandet das (E3005: val muss zu
                // common.type passen), und eine 0 waere schlimmer: 0 Grad ist ein plausibler
                // Messwert, "kein Wert" ist keiner. So bleibt der Vorgabewert bzw. der zuletzt
                // echte Stand erhalten.
                if (p.val === undefined || p.val === null) {
                    continue;
                }
                await this.setStateAsync(`${deviceId}.state.${p.sub}`, { val: p.val, ack: true });
            }
            if (key === 'Status') {
                statusVal = state.Status;
            }
        }
        if (statusVal != null) {
            await this.leafScanBeimEinschalten(deviceId, statusVorher, statusVal);
        }

        // Zeitvorwahl: das Geraet meldet nur die Restdauer bis zum Start ([7,20] = in 7:20).
        // Sie wird vor dem Programmende ausgewertet, denn wartet das Geraet noch, faengt die
        // Restzeit erst beim Start an zu laufen - das Ende liegt dann um die Vorwahl spaeter.
        //
        // Nur im Wartezustand: das Feld bleibt auch im laufenden Programm gefuellt (die
        // Waschmaschine meldete "in 0:17", waehrend sie spuelte). Ungeprueft uebernommen ergaebe
        // das eine Startzeit fuer ein laengst gestartetes Programm und ein um die Vorwahl zu
        // spaetes Ende. WARTEND = 3 (programmiert) und 4 (warten auf Start).
        let startMin = 0;
        if ('StartTime' in state) {
            const status =
                statusVal != null ? statusVal : ((await this.getStateAsync(`${deviceId}.state.status`)) || {}).val;
            const wartend = status === 3 || status === 4;
            startMin = wartend ? objdef.timeToMinutes(state.StartTime) || 0 : 0;
            await this.ensureStartObjects(deviceId);
            if (startMin > 0) {
                const start = new Date(Date.now() + startMin * 60000);
                const hh = String(start.getHours()).padStart(2, '0');
                const mm = String(start.getMinutes()).padStart(2, '0');
                await this.setStateAsync(`${deviceId}.state.startTime`, { val: start.getTime(), ack: true });
                await this.setStateAsync(`${deviceId}.state.startTimeText`, { val: `${hh}:${mm}`, ack: true });
            } else {
                await this.setStateAsync(`${deviceId}.state.startTime`, { val: 0, ack: true });
                await this.setStateAsync(`${deviceId}.state.startTimeText`, { val: '', ack: true });
            }
        }
        // Voraussichtliches Programmende (wie mielecloudservice.estimatedEndTime): jetzt + Vorwahl
        // + Restzeit. Nur wenn eine Restzeit > 0 vorliegt; sonst leeren (kein laufendes Programm).
        // Rohantwort kennt keine Uhrzeit, daher hier berechnet. Minutengenau, das genuegt fuers Ende.
        if ('RemainingTime' in state) {
            const remMin = objdef.timeToMinutes(state.RemainingTime);
            // Geschaetzte Restzeit abgelaufen, Programm laeuft noch ("gleich fertig"): Ende = jetzt,
            // nicht leer - 0 hiesse fuer Skripte "kein Programm".
            const ueberzogen =
                !(remMin > 0) && !!(this._restzeit && this._restzeit[deviceId] && this._restzeit[deviceId].geschaetzt);
            if ((remMin && remMin > 0) || ueberzogen) {
                const end = new Date(Date.now() + (startMin + (remMin || 0)) * 60000);
                await this.setStateAsync(`${deviceId}.state.estimatedEndTime`, { val: end.getTime(), ack: true });
                const hh = String(end.getHours()).padStart(2, '0');
                const mm = String(end.getMinutes()).padStart(2, '0');
                await this.setStateAsync(`${deviceId}.state.estimatedEndTimeText`, { val: `${hh}:${mm}`, ack: true });
            } else {
                // 0 statt null: der Datenpunkt ist als number deklariert, und "kein laufendes
                // Programm" muss hier ausdrueckbar bleiben - anders als bei den Temperaturen
                // waere ein stehengebliebenes altes Programmende irrefuehrend.
                await this.setStateAsync(`${deviceId}.state.estimatedEndTime`, { val: 0, ack: true });
                await this.setStateAsync(`${deviceId}.state.estimatedEndTimeText`, { val: '', ack: true });
            }
        }

        // Fortschritt fuer den Balken auf der Geraetekarte: verstrichen / (verstrichen + Rest).
        if ('RemainingTime' in state || 'ElapsedTime' in state || statusVal != null) {
            const lies = async sub => ((await this.getStateAsync(`${deviceId}.state.${sub}`)) || {}).val;
            const status = statusVal != null ? statusVal : await lies('status');
            const rest = await lies('remainingMinutes');
            const geschaetzt = !!(this._restzeit && this._restzeit[deviceId] && this._restzeit[deviceId].geschaetzt);
            const prozent = restzeit.fortschrittGeschaetzt(
                fortschritt(status, await lies('elapsedMinutes'), rest),
                geschaetzt,
                status,
                rest,
            );
            const obj = await this.getObjectAsync(`${deviceId}.state.progress`);
            if (obj) {
                await this.setStateChangedAsync(`${deviceId}.state.progress`, { val: prozent, ack: true });
            }
        }
        if (statusVal != null || 'RemoteEnable' in state || 'Light' in state) {
            await this.angebotAktualisieren(deviceId, true);
        }

        if (dev && statusVal != null) {
            await this.trackCycle(deviceId, statusVal);
            // Status 2 frisch eingeschaltet: noch ein paar Minuten kurzer Takt, damit Status 3 und
            // das gewaehlte Programm ankommen, bevor das Geraet wieder aus ist (lib/takt.js).
            if (statusVal !== 2) {
                dev.einSeit = null;
            } else if (dev.einSeit == null) {
                dev.einSeit = Date.now();
            }
            dev.active = takt.imBetriebstakt(statusVal, dev.einSeit, Date.now());
            // Endet ein Programm, laeuft die Eco-Abfrage noch eine Weile nach - der
            // Schlussstand steht oft erst nach dem Statuswechsel fest.
            const laeuftJetzt = statusVal === 5 || statusVal === 6;
            // Naehert sich das Programm dem Ende, wird engmaschiger abgelesen - siehe
            // ecoEndspurtPruefen. Das ist die einzige Stelle, an der der Schlussstand
            // ueberhaupt noch zu holen ist.
            if (this.config.ecoFeedback) {
                await this.ecoEndspurtPruefen(deviceId, statusVal);
            }
            if (dev.ecoLaeuft && !laeuftJetzt && !this.ecoNichtsMehrZuHolen(deviceId)) {
                dev.ecoNachlaufBis = Date.now() + ecoRegel.NACHLAUF_MS;
                dev.ecoStabil = 0;
                this.log.debug(
                    `Eco ${deviceId}: program finished, follow-up reading until ` +
                        `${new Date(dev.ecoNachlaufBis).toLocaleTimeString()}`,
                );
                this.ecoSchlussstandHolen(deviceId);
            }
            dev.ecoLaeuft = laeuftJetzt;
        }
    }

    /**
     * Eingefrorene Restzeit hochrechnen (lib/restzeit.js) und state.remainingEstimated fuehren.
     *
     * Feldbericht Merlin123, 04.12.2026 (Trockner TE100CWP): /State meldet die Restzeit nur beim
     * Programmstart und aendert sich danach bis zum Ende nicht mehr. Ohne Hochrechnung standen
     * Restzeit, verstrichene Zeit, Fortschritt und Programmende den ganzen Lauf ueber still.
     *
     * @param {string} deviceId Geraete-ID
     * @param {object} state Antwort von /State (nach restzeitBereinigen)
     * @returns {Promise<object>} die Antwort, bei geschaetzter Restzeit mit den hochgerechneten
     *          RemainingTime/ElapsedTime - das Original bleibt unveraendert
     */
    async restzeitSchaetzen(deviceId, state) {
        if (!state || !('RemainingTime' in state)) {
            return state;
        }
        this._restzeit = this._restzeit || {};
        const wert = async id => {
            const s = await this.getStateAsync(id);
            return s ? s.val : null;
        };
        const statusVorher = await wert(`${deviceId}.state.status`);
        const status = 'Status' in state ? state.Status : statusVorher;
        // Startzeitpunkt des laufenden Programms: der offene Zyklus, sonst der gemerkte Datenpunkt
        // (ueberlebt einen Neustart). Ein Zyklus in der Nachlaufzeit (endeSeit) zaehlt nicht.
        const zyklus = this._cycles && this._cycles[deviceId];
        let start = zyklus && !zyklus.endeSeit ? zyklus.start : null;
        if (!start && this.config.cycleHistory !== false) {
            const gemerkt = await wert(ids.h(deviceId, 'runningSince'));
            start = typeof gemerkt === 'number' && gemerkt > 0 ? gemerkt : null;
        }
        const vorher = this._restzeit[deviceId] || null;
        const e = restzeit.schritt(vorher, {
            jetzt: Date.now(),
            status,
            rest: objdef.timeToMinutes(state.RemainingTime),
            verstrichen: 'ElapsedTime' in state ? objdef.timeToMinutes(state.ElapsedTime) : null,
            start,
            fortsetzung: MieleLocal.LAEUFT.includes(statusVorher),
            warGeschaetzt: (await wert(`${deviceId}.state.remainingEstimated`)) === true,
            gespeichertVerstrichen: await wert(`${deviceId}.state.elapsedMinutes`),
        });
        this._restzeit[deviceId] = e.merk;
        await this.setStateChangedAsync(`${deviceId}.state.remainingEstimated`, { val: e.geschaetzt, ack: true });
        if (e.neu) {
            this.log.info(
                `${this.kennung(deviceId)}: remaining time stands still at ${objdef.timeToHHMM(state.RemainingTime)} ` +
                    `although the programme is running - estimating it from the clock ` +
                    `(state.remainingEstimated = true)`,
            );
        } else if (vorher && vorher.geschaetzt && !e.geschaetzt) {
            this.log.debug(
                `${this.kennung(deviceId)}: remaining time estimate ended (status ${status}, appliance reports ` +
                    `${objdef.timeToHHMM(state.RemainingTime)})`,
            );
        }
        if (!e.geschaetzt) {
            return state;
        }
        return { ...state, RemainingTime: restzeit.alsZeit(e.rest), ElapsedTime: restzeit.alsZeit(e.verstrichen) };
    }

    /**
     * Zyklushistorie fuehren.
     *
     * Das Geraet selbst hebt abgeschlossene Programme nicht auf - der Zyklenzaehler in DOP2
     * 2/138 liefert bei den hier geprueften XKM-Modulen durchgaengig 0, und 2/119 laesst sich
     * keiner Einheit zuordnen (Waschmaschine 6688, Spuelmaschine 434006). Der Adapter zaehlt
     * deshalb selbst: ab dem Start eines Programms wird gemerkt, was laeuft, und beim Uebergang
     * in einen Endzustand ein Eintrag geschrieben. Genau dann stehen auch die Eco-Werte final
     * da - waehrend des Programms meldet die Waschmaschine dort 0.
     *
     * @param deviceId Geraete-ID
     * @param statusVal aktueller Statuswert
     */
    async trackCycle(deviceId, statusVal) {
        if (this.config.cycleHistory === false) {
            return;
        }
        if (!this._cycles) {
            this._cycles = {};
        }
        const laeuft = statusVal === 5 || statusVal === 6;
        let offen = this._cycles[deviceId];
        const geraet = this.devices && this.devices[deviceId];

        // Nach einem Neustart ist der offene Zyklus weg, das Programm laeuft aber weiter. Ohne
        // Wiederaufnahme begann die Zaehlung von vorn: am 22.08.2026 stand im Verlauf
        // "1 Minute, 1,854 kWh" - erfasst war nur die letzte Minute eines mehrstuendigen
        // Waschgangs, weil der Adapter zwischendurch neu gestartet war.
        //
        // Der Startzeitpunkt kommt aus zwei Quellen: bevorzugt aus der Laufzeit, die das Geraet
        // selbst meldet (die stimmt auch, wenn der Adapter waehrend des Programms erst gestartet
        // wurde), ersatzweise aus dem gemerkten Datenpunkt.
        if (laeuft && !offen) {
            let start = null;
            const gelaufen = await this.getStateAsync(`${deviceId}.state.elapsedMinutes`);
            if (gelaufen && typeof gelaufen.val === 'number' && gelaufen.val > 0) {
                start = Date.now() - gelaufen.val * 60000;
            } else {
                const gemerkt = await this.getStateAsync(ids.h(deviceId, 'runningSince'));
                if (gemerkt && typeof gemerkt.val === 'number' && gemerkt.val > 0) {
                    start = gemerkt.val;
                }
            }
            if (start) {
                /*
                 * Auch den Zaehlerstand vom Programmstart zurueckholen.
                 *
                 * Er lebte frueher nur in this._cycles, also im Speicher. Ein Neustart
                 * mitten im Programm nahm ihn mit, und am Ende gab gemessenerVerbrauch
                 * mangels Startwert null zurueck - der gemessene Verbrauch blieb 0, ohne
                 * dass irgendwo ein Fehler stand. Am 06.09.2026 genau so passiert.
                 */
                const gemerkterZaehler = await this.getStateAsync(ids.h(deviceId, 'meterAtStart'));
                let zaehlerStart =
                    gemerkterZaehler && typeof gemerkterZaehler.val === 'number' && gemerkterZaehler.val > 0
                        ? gemerkterZaehler.val
                        : null;
                /*
                 * Kein gemerkter Stand, aber das Programm hat gerade erst begonnen? Dann ist
                 * der aktuelle Stand der richtige. Das ist der Normalfall eines neuen Laufs -
                 * dieser Zweig faengt ihn mit ab, weil das Geraet nach einer Minute bereits
                 * elapsedMinutes = 1 meldet und der Lauf damit wie eine Fortsetzung aussieht.
                 */
                let kontextStart = null;
                if (Date.now() - start < 5 * 60000) {
                    if (zaehlerStart == null) {
                        zaehlerStart = await this.zaehlerStand(deviceId);
                    }
                    // Ebenso die Lebenszaehler des Geraets - siehe kontextVerbrauchBuchen.
                    kontextStart = geraet ? await this.kontextZaehlerStand(deviceId, geraet) : null;
                }
                this._cycles[deviceId] = { start, zaehlerStart, kontextStart };
                offen = this._cycles[deviceId];
                await this.ensureHistoryObjects(deviceId);
                await this.setStateAsync(ids.h(deviceId, 'runningSince'), { val: start, ack: true });
                this.log.debug(`Cycle of ${deviceId} resumed ` + `(running since ${new Date(start).toLocaleString()})`);
            }
        }

        if (laeuft) {
            if (!offen) {
                // Den Eco-Stand beim Start festhalten: Nur wenn er sich bis zum Ende aendert,
                // ist er eine Messung dieses Zyklus und keine Altlast (siehe finishCycle).
                const stand = async id => {
                    const v = await this.getStateAsync(id);
                    return v && typeof v.val === 'number' ? v.val : null;
                };
                this._cycles[deviceId] = {
                    start: Date.now(),
                    ecoEnergieStart: await stand(`${deviceId}.eco.energy`),
                    ecoWasserStart: await stand(`${deviceId}.eco.water`),
                    // Der Stand der Messsteckdose beim Start - siehe gemessenerVerbrauch.
                    zaehlerStart: await this.zaehlerStand(deviceId),
                    // Die Lebenszaehler des Geraets (2/1585) - siehe kontextVerbrauchBuchen.
                    kontextStart: geraet ? await this.kontextZaehlerStand(deviceId, geraet) : null,
                };
                /*
                 * Den Stand aller Leafs beim Start holen - nebenher.
                 *
                 * Das Auslesen dauert je nach Geraet eine Minute (Pause zwischen den Adressen,
                 * siehe leafStaendeLesen). Es darf die Abfrage nicht aufhalten, deshalb laeuft
                 * es nebenher und traegt sich nach, wenn es fertig ist. Der Vergleich auf start
                 * verhindert, dass ein spaet eintreffendes Ergebnis in einen inzwischen
                 * begonnenen zweiten Zyklus faellt.
                 *
                 * Absichtlich NICHT in einem Datenpunkt gesichert: Ein Neustart mitten im
                 * Programm kostet dann die Differenz dieses einen Laufs, was der Datensatz als
                 * unvollstaendig vermerkt - das ist mir lieber als ein weiteres Objekt im Baum.
                 */
                if (this.config.collectorActive) {
                    const meinStart = this._cycles[deviceId].start;
                    this.leafStaendeLesen(deviceId)
                        .then(l => {
                            const z = this._cycles[deviceId];
                            if (z && z.start === meinStart && Object.keys(l).length) {
                                z.leafsStart = l;
                            }
                        })
                        .catch(() => {
                            /* ohne Startstand bleibt es bei den Endwerten */
                        });
                }
                await this.ensureHistoryObjects(deviceId);
                await this.setStateAsync(ids.h(deviceId, 'runningSince'), {
                    val: this._cycles[deviceId].start,
                    ack: true,
                });
                // Damit ein Neustart mitten im Programm die Messung nicht verliert.
                await this.setStateAsync(ids.h(deviceId, 'meterAtStart'), {
                    val: this._cycles[deviceId].zaehlerStart,
                    ack: true,
                });
            } else if (offen.endeSeit) {
                // War nur ein Aussetzer - das Geraet meldete kurz "Aus" und laeuft weiter.
                delete offen.endeSeit;
            }
            // Programmtext erst merken, wenn er vorliegt - beim Start ist er oft noch leer.
            const p = await this.getStateAsync(`${deviceId}.state.programText`);
            const t = await this.getStateAsync(`${deviceId}.state.programTypeText`);
            if (p && p.val) {
                this._cycles[deviceId].program = p.val;
            }
            if (t && t.val) {
                this._cycles[deviceId].programType = t.val;
            }
            return;
        }

        if (!offen) {
            return;
        } // war schon vorher aus

        // Nicht beim ersten "nicht mehr in Betrieb" buchen: die Waschmaschine meldete am
        // 21.08.2026 mitten im Schleudern eine Minute lang "Aus" und lief danach weiter. Ohne
        // Karenzzeit waere daraus ein abgeschlossener plus ein neuer Zyklus geworden.
        if (!offen.endeSeit) {
            offen.endeSeit = Date.now();
            return;
        }
        if (Date.now() - offen.endeSeit < CYCLE_END_GRACE_MS) {
            return;
        }

        delete this._cycles[deviceId];
        await this.setStateAsync(ids.h(deviceId, 'runningSince'), { val: 0, ack: true });
        /*
         * Den Zaehlerstand mit wegraeumen - sonst erbt ihn das naechste Programm.
         *
         * Der Wiederaufnahme-Zweig in trackCycle greift auch bei einem frisch gestarteten
         * Programm: Nach einer Minute meldet das Geraet elapsedMinutes = 1, und der Adapter
         * haelt den neuen Lauf fuer die Fortsetzung eines Neustarts. Blieb hier der alte
         * Startstand stehen, rechnete er am Ende beide Laeufe zusammen. Am 07.09.2026 an der
         * Waschmaschine gesehen: Der zweite Waschgang des Tages startete mit dem
         * Zaehlerstand des ersten, was 1400 statt 2700 Wh ergeben haette.
         */
        await this.setStateAsync(ids.h(deviceId, 'meterAtStart'), { val: 0, ack: true });
        // Als Ende gilt der Zeitpunkt, an dem das Geraet zuerst nicht mehr lief - nicht das
        // Ende der Karenzzeit.
        const ende = offen.endeSeit;
        // Sehr kurze "Zyklen" sind meist ein Fehlstart oder ein Statusflackern beim Einschalten.
        const dauerS = Math.round((ende - offen.start) / 1000);
        if (dauerS < 60) {
            return;
        }

        // EcoFeedback nur uebernehmen, wenn es sich seit dem letzten Zyklus geaendert hat.
        //
        // Nicht jedes Geraet fuehrt die Werte waehrend des Programms nach: Die Waschmaschine
        // WCR860 beantwortet den Eco-Leaf mal mit HTTP 404, mal mit 500, und der zuletzt
        // gelesene Wert bleibt dann einfach stehen. Am 24.08.2026 standen deshalb zwei
        // voellig verschiedene Programme (Baumwolle 214 min, Pflegeleicht 162 min) mit
        // identischen 95,3 l in der Historie - der Wert stammte in Wahrheit aus einem
        // Waschgang funf Tage zuvor. Ein unveraenderter Wert ist keine Messung, sondern ein
        // Ueberbleibsel; er gehoert nicht in die Zyklusbilanz.
        const zahl = async id => {
            const v = await this.getStateAsync(id);
            return v && typeof v.val === 'number' ? v.val : null;
        };
        const frisch = async (id, vorher) => {
            const wert = await zahl(id);
            if (wert == null) {
                return null;
            }
            if (vorher != null && wert === vorher) {
                this.log.debug(
                    `${deviceId}: ${id.split('.').pop()} unchanged at ${wert} ` + '- not taken as cycle consumption',
                );
                return null;
            }
            return wert;
        };
        /*
         * DER GEMESSENE VERBRAUCH - aus der Messsteckdose, nicht aus dem Geraet.
         *
         * WARUM DAS NOETIG IST. Das Geraet nennt zwar eine Energie (eco.energyWh), aber die
         * ist eine ERWARTUNG fuer das Programm, gesetzt beim Start - keine Messung. Am
         * 03.09.2026 belegt: Der Wert stand 2:40 Stunden unveraendert auf 770 Wh, waehrend die
         * Steckdose von 0 auf 847 Wh stieg; ueber den ganzen Lauf mass sie 1158 Wh.
         *
         * Gesucht wurde die echte Zahl auch in den Feldern - vergeblich. Am 06.09.2026 wurden
         * die vier monoton steigenden Felder von 2/6195 gegen drei gemessene Waschgaenge
         * gehalten; kein Verhaeltnis war konstant (Feld 15 kam auf 0,86 / 1,30 / 1,71). Sie
         * steht in keinem Leaf, das dieses Geraet hergibt.
         *
         * Deshalb dieser Weg: Wer eine Messsteckdose davor hat, traegt ihren Zaehler in der
         * Konfiguration ein. Der Adapter merkt sich den Stand bei Programmstart und rechnet
         * am Ende die Differenz - das ist der einzige belastbare Wert, den es gibt.
         */
        const gemessen = await this.gemessenerVerbrauch(deviceId, offen.zaehlerStart);

        const eintrag = {
            start: offen.start,
            ende,
            dauerS,
            program: offen.program || null,
            programType: offen.programType || null,
            energyKwh: await frisch(`${deviceId}.eco.energy`, offen.ecoEnergieStart),
            waterL: await frisch(`${deviceId}.eco.water`, offen.ecoWasserStart),
            gemessenWh: gemessen,
        };

        /*
         * War die letzte Ablesung der Endstand - oder ein Zwischenstand?
         *
         * Der Zyklus wird dadurch NICHT verworfen. Er wandert nur mit einem Vermerk weiter:
         * Die Feldsuche laesst diese Groesse aus, die Kontrolle bucht sie als Luecke statt
         * als Abweichung. Alles andere am Zyklus - Programm, Dauer, Rohfelder, gemessene
         * Energie - bleibt unveraendert erhalten und zaehlt normal.
         *
         * Ein Zwischenstand ist kein Messfehler: Der Zaehler stand wirklich dort. Falsch
         * waere allein, ihn gegen einen Endwert zu rechnen. Siehe lib/eco.js.
         */
        const dev = this.devices && this.devices[deviceId];
        const bewertung = ecoRegel.ablesungBewerten({
            letzteAblesungMs: dev && dev.ecoWasserZuletztMs,
            endeMs: ende,
            wert: eintrag.waterL,
            vorletzterWert: dev ? dev.ecoWasserVorletzter : null,
        });
        if (!bewertung.vollstaendig) {
            eintrag.unvollstaendig = { waterL: bewertung.grund };
            this.log.info(
                `${deviceId}: water value ${eintrag.waterL} l not taken as final value ` + `- ${bewertung.grund}`,
            );
        }
        // Fuer den naechsten Lauf zuruecksetzen, sonst erbt er die Ablesung dieses Programms.
        if (dev) {
            dev.ecoWasserZuletztMs = null;
            dev.ecoWasserLetzter = null;
            dev.ecoWasserVorletzter = null;
        }

        // Verbrauch aus den Lebenszaehlern des Geraets (2/1585) - vor dem Buchen.
        await this.kontextVerbrauchBuchen(deviceId, dev, offen, eintrag).catch(e =>
            this.log.debug(`${this.kennung(deviceId)}: counter consumption not booked - ${e.message}`),
        );
        await this.appendCycle(deviceId, eintrag);
        await this.sammlungAufnehmen(deviceId, eintrag);

        // Den gemessenen Verbrauch sichtbar machen - fuer die App und fuer die Auswertung.
        if (eintrag.gemessenWh != null) {
            await this.setStateAsync(ids.h(deviceId, 'measuredLast'), { val: eintrag.gemessenWh, ack: true });
            const bisher = await this.getStateAsync(ids.h(deviceId, 'measuredTotal'));
            const summe = ((bisher && bisher.val) || 0) + eintrag.gemessenWh / 1000;
            await this.setStateAsync(ids.h(deviceId, 'measuredTotal'), {
                val: Math.round(summe * 1000) / 1000,
                ack: true,
            });
            this.log.info(
                `${deviceId}: measured consumption ${eintrag.gemessenWh} Wh ` + `(${eintrag.program || 'program'})`,
            );
        }
    }

    /**
     * Der Datenpunkt der Messsteckdose zu diesem Geraet - oder null.
     *
     * Zugeordnet wird ueber die Seriennummer, weil sie im Objektbaum ohnehin der
     * Geraeteschluessel ist. Fehlt der Eintrag, gibt es eben keinen gemessenen Verbrauch;
     * alles andere laeuft unveraendert weiter.
     *
     * @param deviceId Geraete-ID
     */
    zaehlerDatenpunkt(deviceId) {
        const liste = this.config.energyMeters || [];
        const treffer = liste.find(z => z && String(z.serial || '').trim() === String(deviceId));
        const dp = treffer && String(treffer.stateId || '').trim();
        return dp || null;
    }

    /**
     * Den aktuellen Zaehlerstand lesen - null, wenn es keinen gibt.
     *
     * @param deviceId Geraete-ID
     */
    async zaehlerStand(deviceId) {
        const dp = this.zaehlerDatenpunkt(deviceId);
        if (!dp) {
            return null;
        }
        try {
            const st = await this.getForeignStateAsync(dp);
            return st && typeof st.val === 'number' ? st.val : null;
        } catch (e) {
            this.log.debug(`${deviceId}: meter ${dp} not readable - ${e.message}`);
            return null;
        }
    }

    /**
     * Was zwischen Programmstart und jetzt verbraucht wurde.
     *
     * Ein Zaehler laeuft immer aufwaerts; faellt er, wurde er zurueckgesetzt oder die
     * Steckdose getauscht. Dann ist die Differenz unbrauchbar und es gibt lieber keinen Wert
     * als einen falschen.
     *
     * @param deviceId Geraete-ID
     * @param standBeimStart Zaehlerstand beim Programmstart
     */
    async gemessenerVerbrauch(deviceId, standBeimStart) {
        if (standBeimStart == null) {
            return null;
        }
        const jetzt = await this.zaehlerStand(deviceId);
        if (jetzt == null || jetzt < standBeimStart) {
            return null;
        }
        return Math.round((jetzt - standBeimStart) * 10) / 10;
    }

    /**
     * Einen Datensatz fuer die Feldzuordnung mitschreiben - freiwillig, standardmaessig aus.
     *
     * Wozu: Die Feldindizes des Eco-Leaf unterscheiden sich je Baureihe. Wer ein anderes Modell
     * hat und mithelfen moechte, schaltet diese Sammlung ein; aus zehn Zyklen mit bekannten
     * Vergleichswerten laesst sich ablesen, welches Feld welche Groesse traegt.
     *
     * Datenschutz: Die Daten bleiben in der eigenen Instanz. Der Adapter versendet nichts und
     * wertet nichts aus. Die Seriennummer wird bewusst nicht mitgeschrieben - sie benennt einen
     * Haushalt, und fuer die Feldzuordnung genuegt das Modell. Siehe lib/sammler.js.
     *
     * @param deviceId Geraete-ID
     * @param eintrag der Datensatz
     */
    async sammlungAufnehmen(deviceId, eintrag) {
        if (!this.config.collectorActive) {
            return;
        }
        try {
            const lies = async pfad => {
                const s = await this.getStateAsync(`${deviceId}.${pfad}`);
                return s ? s.val : null;
            };
            let felder = {};
            try {
                felder = JSON.parse(await lies('eco.fieldsJson')) || {};
            } catch {
                /* leer */
            }

            let cloud = null;
            if (this.config.collectorCloud) {
                cloud = await this.cloudWerteLesen(deviceId);
            }

            const satz = sammler.datensatzBauen({
                // Start und Ende des Programms - ohne sie liess sich ein Datensatz spaeter keinem
                // Waschgang zuordnen (15.09.2026).
                start: eintrag.start,
                ende: eintrag.ende,
                modell: {
                    techType: await lies('info.techType'),
                    matNumber: await lies('info.matNumber'),
                    xkmType: await lies('info.xkmType'),
                    xkmVersion: await lies('info.xkmVersion'),
                    protocolVersion: await lies('info.protocolVersion'),
                },
                programm: {
                    id: await lies('state.programId'),
                    text: eintrag.program,
                    art: await lies('state.programType'),
                    artText: eintrag.programType,
                    dauerMin: Math.round((eintrag.dauerS || 0) / 60),
                    temperatur: await lies('state.targetTemperature'),
                },
                felder,
                // Der Leaf-Stand vom Programmstart, falls er rechtzeitig kam.
                leafsStart: eintrag.leafsStart,
                cloud,
                // Der gemessene Verbrauch - die einzige belastbare Energiezahl, die es gibt.
                gemessenWh: eintrag.gemessenWh ?? null,
                unvollstaendig: eintrag.unvollstaendig || null,
            });

            let bisher = [];
            try {
                bisher = JSON.parse(await lies(`${ids.KANAL.collection}.${ids.SAMMLUNG.records}`)) || [];
            } catch {
                /* leer */
            }
            const neu = sammler.aufnehmen(bisher, satz);
            await this.setStateAsync(ids.s(deviceId, 'records'), { val: JSON.stringify(neu), ack: true });
            await this.setStateAsync(ids.s(deviceId, 'cycles'), { val: neu.length, ack: true });
            await this.setStateAsync(ids.s(deviceId, 'progress'), { val: sammler.fortschritt(neu), ack: true });

            /*
             * Die Schlussstaende aller Leafs nachtragen - im Hintergrund.
             *
             * Nicht abgewartet: Der Durchgang dauert je nach Geraet eine knappe Minute (fuenf
             * Sekunden Pause je Adresse, damit das Modul nebenher noch arbeiten kann). Der
             * Zyklusabschluss wuerde sonst genau so lange stehen, und daran haengen Statistik,
             * Verlauf und Push-Meldung.
             */
            this.leafsAbschlussNachtragen(deviceId).catch(e =>
                this.log.debug(`${deviceId}: final leaf reading - ${e.message}`),
            );

            /*
             * Sammeln allein beantwortet nichts - deshalb gleich die Auswertung.
             *
             * Sie haelt jedes Feld gegen die Vergleichswerte und sagt, welches der
             * gesuchten Groesse folgt. Genau das haette den Fehler vom 28.08.2026 am Tag
             * seines Entstehens gezeigt: Feld 40 meldete zehn Tage lang konstant 95,3 l,
             * und ein Feld, das sich nie aendert, kann keine Groesse sein, die sich
             * aendert. Siehe lib/feldsuche.js.
             *
             * Uebernommen wird nichts von selbst. Der Befund ist ein Text zum Lesen; ob
             * eine Feldzuordnung geaendert wird, entscheidet der Mensch davor. Eine
             * Zuordnung, die sich unbemerkt selbst umstellt, waere genau die Art Aenderung,
             * die erst auffaellt, wenn die Jahresstatistik nicht mehr stimmt.
             */
            const befund = feldsuche.befund(neu, {
                energie: this.config.ecoEnergyIdx,
                wasser: this.config.ecoWaterIdx,
            });
            await this.setStateAsync(ids.s(deviceId, 'finding'), { val: befund, ack: true });

            /*
             * Die laufende Kontrolle - siehe lib/kontrolle.js.
             *
             * Sie fragt etwas anderes als die Feldsuche darueber: nicht "welches Feld
             * traegt die Groesse", sondern "liefert das eingestellte Feld weiterhin
             * richtige Werte". Am 04.09.2026 wurde Feld 21 als Wasserzaehler belegt
             * (0,49 % mittlere Abweichung ueber acht Zyklen) - ein Firmware-Update kann
             * die Feldreihenfolge verschieben, ohne dass es jemand ankuendigt, und dann
             * bleiben die Zahlen plausibel und sind trotzdem falsch.
             */
            const vergleich = kontrolle.vergleichen({
                zeit: Date.now(),
                programm: eintrag.program,
                lokal: { waterL: eintrag.waterL, energyKwh: eintrag.energyKwh },
                cloud,
                manuell: satz.manuell,
                unvollstaendig: eintrag.unvollstaendig || null,
            });
            if (vergleich) {
                let bisherK = [];
                try {
                    bisherK = JSON.parse(await lies(`${ids.KANAL.collection}.${ids.SAMMLUNG.checkJson}`)) || [];
                } catch {
                    /* leer */
                }
                const verlauf = kontrolle.aufnehmen(bisherK, vergleich);
                await this.setStateAsync(ids.s(deviceId, 'checkJson'), { val: JSON.stringify(verlauf), ack: true });
                const text = kontrolle.bericht(verlauf);
                await this.setStateAsync(ids.s(deviceId, 'check'), { val: text, ack: true });
                // Ins Log nur bei einer Reihe von Ausreissern - sonst stuende hier nach
                // jedem Waschgang dieselbe Zeile.
                for (const groesse of ['waterL', 'energyKwh']) {
                    if (kontrolle.stand(verlauf, groesse).warnt) {
                        this.log.warn(`${deviceId}: ${text}`);
                        break;
                    }
                }
            }

            this.log.info(`${deviceId}: record for the field mapping added ` + `(${neu.length} collected)`);
            // Ins Log nur, wenn die Suche der Einstellung widerspricht - sonst waere es
            // bei jedem Waschgang dieselbe Zeile.
            if (/ is configured/.test(befund)) {
                this.log.warn(`${deviceId}: ${befund}`);
            }
        } catch (e) {
            // Die Sammlung darf den Zyklus nie stoeren - sie ist eine Zugabe, kein Kernstueck.
            this.log.warn(`${deviceId}: record could not be added - ${e.message}`);
        }
    }

    /**
     * Energie und Wasser aus dem Cloud-Adapter lesen, wenn der Nutzer den Vergleich einschaltet.
     *
     * Ohne einen Vergleichswert ist ein Datensatz wertlos: Man saehe zwar, welche Felder sich
     * bewegen, aber nicht, welches davon die Kilowattstunden sind. Die Cloud liefert ihn
     * automatisch; wer sie nicht angebunden hat, traegt die Werte von Hand aus der Miele-App
     * nach (sammlung.eingabeEnergie / eingabeWasser).
     *
     * Der Wert wird waehrend des Programms mitgefuehrt und beim Ende zurueckgesetzt - deshalb
     * der Hoechstwert der letzten Stunde und nicht der Augenblickswert.
     */
    /**
     * Nach einem Programm einmal ueber ALLE antwortenden Leafs gehen - schonend.
     *
     * DIE REIHENFOLGE IST ABSICHT: erst den Datensatz sichern, dann die Leafs lesen. Bricht
     * der Durchgang ab, weil das Geraet abgeschaltet wurde, fehlen ein paar Leafs - der
     * Datensatz selbst steht aber bereits vollstaendig da.
     *
     * SCHONEND HEISST: fuenf Sekunden zwischen zwei Anfragen, wie im Leaf-Scan. Am 04.09.2026
     * hatte ein Durchgang mit 400 ms das WLAN-Modul der Waschmaschine dazu gebracht, beide
     * Verbindungen abzuwerfen - die lokale und die zur Cloud. Lieber eine Minute laenger.
     *
     * Was dabei herauskommt, ist derselbe Satz Istwerte, den auch die Datenpunkte bekommen -
     * gedeutet, nicht roh. Der Rohverlauf steht daneben in sammlung.leafVerlaufJson.
     */
    /**
     * Den Stand aller antwortenden Leafs einmal auslesen.
     *
     * WOZU GETRENNT. Bis 0.3.37 geschah das nur am Programmende. Fuer das Eco-Leaf 2/6195
     * reicht das, weil dessen Felder je Programm zurueckgesetzt werden. Alle anderen Adressen
     * fuehren Lebenszaehler - eine Betriebsstundenzahl von 4711 sagt ueber einen einzelnen
     * Waschgang nichts. Verbrauch steht dort erst in der DIFFERENZ zwischen Anfang und Ende,
     * und genau diese Adressen sind der einzige Weg bei Geraeten, die 2/6195 nicht beantworten
     * (die Spuelmaschine dieses Haushalts etwa). Deshalb wird jetzt beides gelesen.
     *
     * @param {string} deviceId Geraete-ID
     * @returns {Promise<object>} {"2/119": {"1": 4711, ...}, ...} - leer, wenn nichts zu holen war
     */
    async leafStaendeLesen(deviceId) {
        const dev = this.devices && this.devices[deviceId];
        if (!dev) {
            return {};
        }

        const stand = await this.getStateAsync(ids.s(deviceId, 'scanJson'));
        let gefunden = {};
        try {
            gefunden = JSON.parse((stand && stand.val) || '{}') || {};
        } catch {
            return {};
        }
        const liste = Object.entries(gefunden)
            .filter(([, v]) => v && v.antwortet)
            .map(([k]) => k);
        if (!liste.length) {
            return {};
        }

        const leafs = {};
        for (const schluessel of liste) {
            const [unit, attr] = schluessel.split('/').map(Number);
            if (!unit || !attr) {
                continue;
            }
            try {
                const res = await dev.api.readDop2(dev.route, unit, attr, 0, 0, leafscan.SCAN_TIMEOUT_MS);
                if (res.status === 200 && res.headers['x-signature']) {
                    const { fields } = this.leafLesen(res);
                    const werte = {};
                    for (const w of datenpunkte.istwerte(schluessel, fields)) {
                        werte[w.pfad] = w.wert;
                    }
                    /*
                     * Leafs ohne Namenstabelle bleiben nicht aussen vor.
                     *
                     * istwerte() kennt nur benannte Strukturen. Gerade die unbenannten sind aber
                     * die interessanten - bei der Spuelmaschine antworten elf Adressen, die kein
                     * oeffentliches Projekt kennt. Fuer sie wird der flache Rohwert genommen.
                     */
                    if (!Object.keys(werte).length) {
                        Object.assign(werte, this.leafLesen(res).werte);
                    }
                    if (Object.keys(werte).length) {
                        leafs[schluessel] = werte;
                    }
                }
            } catch {
                /* ein Fehlschlag beendet den Durchgang nicht */
            }
            await new Promise(r => this.setTimeout(r, leafscan.PAUSE_MS));
        }
        return leafs;
    }

    /**
     * Den Schlussstand der Leafs an den zuletzt gesammelten Datensatz haengen.
     *
     * @param deviceId Geraete-ID
     */
    async leafsAbschlussNachtragen(deviceId) {
        if (!this.config.collectorActive) {
            return;
        }
        const leafs = await this.leafStaendeLesen(deviceId);
        if (!Object.keys(leafs).length) {
            return;
        }

        const alt = await this.getStateAsync(ids.s(deviceId, 'records'));
        let bisher = [];
        try {
            bisher = JSON.parse((alt && alt.val) || '[]') || [];
        } catch {
            return;
        }
        const neu = sammler.leafsNachtragen(bisher, leafs);
        await this.setStateAsync(ids.s(deviceId, 'records'), { val: JSON.stringify(neu), ack: true });
        this.log.debug(`${deviceId}: final reading of ${Object.keys(leafs).length} leafs added.`);
    }

    async cloudWerteLesen(deviceId) {
        const instanz = this.config.collectorCloudInstance || 'mielecloudservice.0';
        const holen = async feld => {
            const s = await this.getForeignStateAsync(`${instanz}.${deviceId}.EcoFeedback.${feld}`).catch(() => null);
            return s && typeof s.val === 'number' && s.val > 0 ? s.val : null;
        };
        const energyKwh = await holen('currentEnergyConsumption');
        const waterL = await holen('currentWaterConsumption');
        return energyKwh != null || waterL != null ? { energyKwh, waterL } : null;
    }

    /**
     * Haengt einen Zyklus an Ringpuffer und Summen an und schreibt ihn in die Historie.
     *
     * @param deviceId Geraete-ID
     * @param eintrag der abgeschlossene Zyklus
     */
    async appendCycle(deviceId, eintrag) {
        await this.ensureHistoryObjects(deviceId);

        const ring = Math.max(1, this.config.cycleRingSize || 50);
        const tage = Math.max(1, this.config.historyDays || 730);
        const grenze = Date.now() - tage * 86400000;

        let liste = [];
        const alt = await this.getStateAsync(`${deviceId}.history.cyclesJson`);
        try {
            liste = JSON.parse(alt && alt.val) || [];
        } catch {
            liste = [];
        }
        liste.unshift(eintrag);
        liste = liste.filter(e => e && e.ende >= grenze).slice(0, ring);
        await this.setStateAsync(`${deviceId}.history.cyclesJson`, { val: JSON.stringify(liste), ack: true });

        // Summen laufen unabhaengig vom Ringpuffer weiter - sie sollen nicht schrumpfen,
        // wenn alte Eintraege herausfallen.
        for (const [sub, wert] of [
            ['cycleCount', 1],
            ['energyTotal', eintrag.energyKwh || 0],
            ['waterTotal', eintrag.waterL || 0],
            ['runtimeHours', eintrag.dauerS / 3600],
        ]) {
            const v = await this.getStateAsync(`${deviceId}.history.${sub}`);
            const bisher = v && typeof v.val === 'number' ? v.val : 0;
            const neu = sub === 'cycleCount' ? bisher + 1 : Math.round((bisher + wert) * 1000) / 1000;
            await this.setStateAsync(`${deviceId}.history.${sub}`, { val: neu, ack: true });
        }

        // Zusaetzlich in history.0, damit sich spaeter Diagramme ueber beliebige Zeitraeume
        // bauen lassen, ohne dass der Ringpuffer alles tragen muss. Zeitstempel ist das
        // Zyklusende, nicht der Schreibzeitpunkt.
        const instanz = this.config.historyInstance || 'history.0';
        if (this.config.historyWrite !== false) {
            for (const [sub, wert] of [
                ['energyKwh', eintrag.energyKwh],
                ['waterL', eintrag.waterL],
                ['durationMin', Math.round(eintrag.dauerS / 60)],
            ]) {
                if (wert == null) {
                    continue;
                }
                this.sendTo(instanz, 'storeState', {
                    id: `${this.namespace}.${deviceId}.history.${sub}`,
                    state: { val: wert, ts: eintrag.ende, ack: true },
                });
            }
        }
        await this.updateStats(deviceId, eintrag);
        this.log.info(
            `Cycle recorded (${deviceId}): ${eintrag.program || 'unknown program'}, ` +
                `${Math.round(eintrag.dauerS / 60)} min, ${eintrag.energyKwh ?? '-'} kWh, ${eintrag.waterL ?? '-'} l`,
        );
    }

    /**
     * Kennzahlen je Zeitraum und Programm fortschreiben - dasselbe, was die Hersteller-App
     * zeigt: Verbrauch pro Programm, Programmnutzung und der Vergleich mit dem Vorzeitraum.
     * Der Zustand liegt im Geraeteobjekt, damit er einen Neustart uebersteht.
     *
     * @param deviceId Geraete-ID
     * @param eintrag der abgeschlossene Zyklus
     */
    async updateStats(deviceId, eintrag) {
        const obj = await this.getObjectAsync(deviceId);
        const vorher = obj && obj.native && obj.native.stats;
        const stand = stats.verbuchen(vorher, eintrag);
        await this.extendObjectAsync(deviceId, { native: { stats: stand } });

        const a = stats.ausgabe(stand);
        await this.ensureStatsObjects(deviceId);
        for (const zeitraum of ['week', 'month', 'year']) {
            const z = a[zeitraum];
            for (const [sub, wert] of Object.entries({
                cycles: z.cycles,
                energy: z.energy,
                water: z.water,
                runtimeHours: z.runtimeHours,
                avgEnergy: z.avgEnergy,
                avgWater: z.avgWater,
                prevCycles: z.prevCycles,
                prevEnergy: z.prevEnergy,
                prevWater: z.prevWater,
                prevAvgEnergy: z.prevAvgEnergy,
                prevAvgWater: z.prevAvgWater,
            })) {
                // null nur bei Mittelwerten ohne Grundlage - dann den Datenpunkt auslassen,
                // damit keine 0 als gemessener Wert erscheint.
                if (wert === null) {
                    continue;
                }
                await this.setStateAsync(`${deviceId}.stats.${zeitraum}.${sub}`, { val: wert, ack: true });
            }
            if (z.key) {
                await this.setStateAsync(`${deviceId}.stats.${zeitraum}.period`, { val: z.key, ack: true });
            }
            if (z.prevKey) {
                await this.setStateAsync(`${deviceId}.stats.${zeitraum}.prevPeriod`, { val: z.prevKey, ack: true });
            }
            // Je Zeitraum eine eigene Programmliste - sonst liesse sich in der Anzeige nicht
            // zwischen Monat und Jahr umschalten, ohne alles neu zu rechnen.
            await this.setStateAsync(`${deviceId}.stats.${zeitraum}.programsJson`, {
                val: JSON.stringify(z.programs || []),
                ack: true,
            });
        }
        await this.setStateAsync(`${deviceId}.stats.programsJson`, { val: JSON.stringify(a.programs), ack: true });
        // Alle Monate und Jahre einzeln - damit sich in der Anzeige ein bestimmter Zeitraum
        // waehlen laesst, nicht nur der laufende und der davor.
        await this.setStateAsync(`${deviceId}.stats.monthsJson`, { val: JSON.stringify(a.months), ack: true });
        await this.setStateAsync(`${deviceId}.stats.yearsJson`, { val: JSON.stringify(a.years), ack: true });
        for (const [sub, wert] of Object.entries(a.total)) {
            if (wert === null) {
                continue;
            }
            await this.setStateAsync(`${deviceId}.stats.total.${sub}`, { val: wert, ack: true });
        }
    }

    async ensureStartObjects(deviceId) {
        if (!this._startCreated) {
            this._startCreated = {};
        }
        if (this._startCreated[deviceId]) {
            return;
        }
        const de = this.config.germanNames !== false;
        await this.extendObjectAsync(`${deviceId}.state.startTime`, {
            type: 'state',
            common: {
                name: namen.text('Startzeit (Zeitstempel)', 'Start time (timestamp)', de),
                type: 'number',
                role: 'date',
                def: 0,
                read: true,
                write: false,
            },
            native: {},
        });
        await this.extendObjectAsync(`${deviceId}.state.startTimeText`, {
            type: 'state',
            common: {
                name: namen.text('Startzeit', 'Start time', de),
                type: 'string',
                role: 'text',
                def: '',
                read: true,
                write: false,
            },
            native: {},
        });
        this._startCreated[deviceId] = true;
    }

    /**
     * Datenpunkte fuer die Abfragestatistik.
     *
     * Die Poll-Fehler landeten bisher nur in log.debug - im Normalbetrieb also nirgends. Dass
     * die Waschmaschine zeitweise jede zweite Abfrage verwarf, liess sich deshalb nur mit einer
     * eigens laufenden Messung zeigen. Die Quote steht jetzt dauerhaft am Geraet.
     *
     * @param deviceId Geraete-ID
     */
    async ensureDiagObjects(deviceId) {
        if (!this._diagCreated) {
            this._diagCreated = {};
        }
        if (this._diagCreated[deviceId]) {
            return;
        }
        const de = this.config.germanNames !== false;
        const felder = [
            [
                'pollErrorRate',
                namen.text('Fehlerquote der Abfragen', 'Polling error rate', de),
                'number',
                'value',
                '%',
                0,
            ],
            [
                'pollErrors',
                namen.text('Fehlerhafte Abfragen (1 h)', 'Failed polls (1 h)', de),
                'number',
                'value',
                '',
                0,
            ],
            ['pollTotal', namen.text('Abfragen (1 h)', 'Polls (1 h)', de), 'number', 'value', '', 0],
            [
                'pollRetries',
                namen.text('Erst im zweiten Versuch geglückt (1 h)', 'Succeeded on retry (1 h)', de),
                'number',
                'value',
                '',
                0,
            ],
            ['lastError', namen.text('Letzter Abfragefehler', 'Last polling error', de), 'string', 'text', '', ''],
        ];
        for (const [sub, name, type, role, unit, def] of felder) {
            await this.extendObjectAsync(`${deviceId}.info.${sub}`, {
                type: 'state',
                common: { name, type, role, unit: unit || undefined, def, read: true, write: false },
                native: {},
            });
        }
        this._diagCreated[deviceId] = true;
    }

    /**
     * Eine Abfrage verbuchen und die Quote fortschreiben.
     *
     * Gezaehlt wird ueber ein gleitendes Fenster von einer Stunde: eine Gesamtquote seit
     * Adapterstart wuerde eine laengst behobene Stoerung noch tagelang mitschleppen.
     */
    /**
     * Haelt fest, wie der Statusabruf ausgegangen ist - gleitendes Fenster ueber eine Stunde.
     *
     * [erholt] = erst der zweite Versuch hat geklappt. Das zaehlt bewusst NICHT als Fehler (die
     * Daten sind ja da), wird aber getrennt ausgewiesen: Nur so bleibt sichtbar, wie oft ein
     * Geraet zickt, ohne dass die Fehlerquote Alarm schlaegt, obwohl nichts fehlt.
     *
     * @param deviceId Geraete-ID
     * @param fehler Fehler des Abrufs, null bei Erfolg
     * @param erholt ob er erst im zweiten Versuch gelang
     */
    async verbucheAbfrage(deviceId, fehler, erholt = false) {
        if (!this._diag) {
            this._diag = {};
        }
        const d = (this._diag[deviceId] = this._diag[deviceId] || { versuche: [] });
        const jetzt = Date.now();
        d.versuche.push({ ts: jetzt, fehler: fehler ? fehler.message : null, erholt });
        const grenze = jetzt - 3600000;
        while (d.versuche.length && d.versuche[0].ts < grenze) {
            d.versuche.shift();
        }

        const gesamt = d.versuche.length;
        const schlecht = d.versuche.filter(v => v.fehler).length;
        const erholte = d.versuche.filter(v => v.erholt).length;
        await this.ensureDiagObjects(deviceId);
        await this.setStateAsync(`${deviceId}.info.pollTotal`, { val: gesamt, ack: true });
        await this.setStateAsync(`${deviceId}.info.pollErrors`, { val: schlecht, ack: true });
        await this.setStateAsync(`${deviceId}.info.pollRetries`, { val: erholte, ack: true });
        await this.setStateAsync(`${deviceId}.info.pollErrorRate`, {
            val: gesamt ? Math.round((schlecht / gesamt) * 1000) / 10 : 0,
            ack: true,
        });
        if (fehler) {
            const t = new Date(jetzt);
            const hh = String(t.getHours()).padStart(2, '0');
            const mm = String(t.getMinutes()).padStart(2, '0');
            const ss = String(t.getSeconds()).padStart(2, '0');
            await this.setStateAsync(`${deviceId}.info.lastError`, {
                val: `${hh}:${mm}:${ss} ${fehler.message}`,
                ack: true,
            });
        }
    }

    async ensureStatsObjects(deviceId) {
        if (!this._statsCreated) {
            this._statsCreated = {};
        }
        if (this._statsCreated[deviceId]) {
            return;
        }
        const de = this.config.germanNames !== false;
        const NAME = {
            week: namen.text('Woche', 'Week', de),
            month: namen.text('Monat', 'Month', de),
            year: namen.text('Jahr', 'Year', de),
            total: namen.text('Gesamt', 'Total', de),
        };
        const FELD = {
            cycles: [namen.text('Programme', 'Cycles', de), '', 'value'],
            energy: [namen.text('Energie', 'Energy', de), 'kWh', 'value.power.consumption'],
            // Rolle 'value' statt 'value.volume': Letztere steht im ioBroker-Katalog
            // fuer die Lautstaerke, nicht fuer eine Wassermenge - die Repository-
            // Pruefung quittierte das 49-mal mit E1008. Eine eigene Rolle fuer
            // Verbrauchsmengen gibt es nicht: 'value.water' ist ein Prozent-Fuellstand,
            // 'value.fill' beschreibt einen Fuellstand statt eines Verbrauchs. Die
            // Adapter mielecloudservice und clage-dsx nehmen fuer dieselbe Groesse
            // ebenfalls 'value' mit Einheit 'l'.
            water: [namen.text('Wasser', 'Water', de), 'l', 'value'],
            runtimeHours: [namen.text('Laufzeit', 'Runtime', de), 'h', 'value.interval'],
            avgEnergy: [namen.text('Energie je Programm', 'Energy per cycle', de), 'kWh', 'value.power.consumption'],
            avgWater: [namen.text('Wasser je Programm', 'Water per cycle', de), 'l', 'value'],
            prevCycles: [namen.text('Programme (Vorzeitraum)', 'Cycles (previous)', de), '', 'value'],
            prevEnergy: [
                namen.text('Energie (Vorzeitraum)', 'Energy (previous)', de),
                'kWh',
                'value.power.consumption',
            ],
            prevWater: [namen.text('Wasser (Vorzeitraum)', 'Water (previous)', de), 'l', 'value'],
            prevAvgEnergy: [
                namen.text('Energie je Programm (Vorzeitraum)', 'Energy per cycle (previous)', de),
                'kWh',
                'value.power.consumption',
            ],
            prevAvgWater: [
                namen.text('Wasser je Programm (Vorzeitraum)', 'Water per cycle (previous)', de),
                'l',
                'value',
            ],
        };
        await this.extendObjectAsync(`${deviceId}.stats`, {
            type: 'channel',
            common: { name: namen.text('Auswertung', 'Statistics', de) },
            native: {},
        });
        for (const zeitraum of ['week', 'month', 'year', 'total']) {
            await this.extendObjectAsync(`${deviceId}.stats.${zeitraum}`, {
                type: 'channel',
                common: { name: NAME[zeitraum] },
                native: {},
            });
            const felder =
                zeitraum === 'total'
                    ? ['cycles', 'energy', 'water', 'runtimeHours', 'avgEnergy', 'avgWater']
                    : Object.keys(FELD);
            for (const sub of felder) {
                const [name, einheit, rolle] = FELD[sub];
                await this.extendObjectAsync(`${deviceId}.stats.${zeitraum}.${sub}`, {
                    type: 'state',
                    common: {
                        name,
                        type: 'number',
                        role: rolle,
                        unit: einheit || undefined,
                        def: 0,
                        read: true,
                        write: false,
                    },
                    native: {},
                });
            }
            if (zeitraum !== 'total') {
                await this.extendObjectAsync(`${deviceId}.stats.${zeitraum}.programsJson`, {
                    type: 'state',
                    common: {
                        name: namen.text('Verbrauch je Programm (JSON)', 'Consumption per program (JSON)', de),
                        type: 'string',
                        role: 'json',
                        def: '[]',
                        read: true,
                        write: false,
                    },
                    native: {},
                });
                for (const [sub, name] of [
                    ['period', namen.text('Zeitraum', 'Period', de)],
                    ['prevPeriod', namen.text('Vorzeitraum', 'Previous period', de)],
                ]) {
                    await this.extendObjectAsync(`${deviceId}.stats.${zeitraum}.${sub}`, {
                        type: 'state',
                        common: { name, type: 'string', role: 'text', def: '', read: true, write: false },
                        native: {},
                    });
                }
            }
        }
        await this.extendObjectAsync(`${deviceId}.stats.programsJson`, {
            type: 'state',
            common: {
                name: namen.text('Verbrauch je Programm (JSON)', 'Consumption per program (JSON)', de),
                type: 'string',
                role: 'json',
                def: '[]',
                read: true,
                write: false,
            },
            native: {},
        });
        for (const [sub, name] of [
            ['monthsJson', namen.text('Monate einzeln (JSON)', 'Individual months (JSON)', de)],
            ['yearsJson', namen.text('Jahre einzeln (JSON)', 'Individual years (JSON)', de)],
        ]) {
            await this.extendObjectAsync(`${deviceId}.stats.${sub}`, {
                type: 'state',
                common: { name, type: 'string', role: 'json', def: '[]', read: true, write: false },
                native: {},
            });
        }
        this._statsCreated[deviceId] = true;
    }

    /**
     * extendObject nur, wenn das Objekt fehlt oder sich etwas geaendert hat.
     *
     * Ein unnoetiger Schreibvorgang setzt beim history-Adapter einen Leerpunkt in den Verlauf
     * (siehe lib/objektabgleich.js) - bei jedem Adapterstart eine Luecke im Diagramm.
     *
     * @param {string} id Objekt-ID relativ zur Instanz
     * @param {object} soll Objekt, wie extendObject es bekaeme
     */
    async objektNachziehen(id, soll) {
        if (mussNachziehen(await this.getObjectAsync(id), soll)) {
            await this.extendObjectAsync(id, soll);
        }
    }

    async ensureHistoryObjects(deviceId) {
        if (!this._histCreated) {
            this._histCreated = {};
        }
        if (this._histCreated[deviceId]) {
            return;
        }
        /*
         * Die Sammlung gleich mit anlegen.
         *
         * Sie haengt nicht am Eco-Abruf: Der findet nur waehrend eines laufenden Programms
         * statt, und bis dahin gaebe es die Eingabefelder nicht - wer Werte aus der Miele-App
         * nachtragen will, faende nichts vor. Die Historie entsteht dagegen beim Start.
         */
        await this.ensureSammlungObjects(deviceId);
        const de = this.config.germanNames !== false;
        await this.objektNachziehen(`${deviceId}.history`, {
            type: 'channel',
            common: { name: namen.text('Verlauf', 'History', de) },
            native: {},
        });
        const defs = [
            [
                'cyclesJson',
                namen.text('Letzte Programme (JSON)', 'Recent cycles (JSON)', de),
                'string',
                'json',
                '',
                '[]',
            ],
            ['cycleCount', namen.text('Programme gesamt', 'Cycles total', de), 'number', 'value', '', 0],
            ['runtimeHours', namen.text('Laufzeit gesamt', 'Runtime total', de), 'number', 'value.interval', 'h', 0],
            [
                'energyTotal',
                namen.text('Energie gesamt', 'Energy total', de),
                'number',
                'value.power.consumption',
                'kWh',
                0,
            ],
            /*
             * Der GEMESSENE Verbrauch - aus der Messsteckdose, nicht aus dem Geraet.
             *
             * Getrennt von 'energyTotal' gefuehrt, weil beide Zahlen verschiedene Dinge sind:
             * energyTotal summiert, was das Geraet meldet - und das ist seine Erwartung fuer
             * das Programm, keine Messung (am 03.09.2026 belegt: 770 Wh gemeldet, 1158 Wh
             * gemessen). Wer beides in einen Topf wuerfe, bekaeme eine Summe, die nichts mehr
             * bedeutet.
             *
             * Bleibt leer, solange kein Zaehler konfiguriert ist.
             */
            [
                ids.HISTORY.measuredLast,
                namen.text('Gemessener Verbrauch (letztes Programm)', 'Measured consumption (last cycle)', de),
                'number',
                'value.power.consumption',
                'Wh',
                0,
            ],
            [
                ids.HISTORY.measuredTotal,
                namen.text('Gemessener Verbrauch gesamt', 'Measured consumption total', de),
                'number',
                'value.power.consumption',
                'kWh',
                0,
            ],
            ['waterTotal', namen.text('Wasser gesamt', 'Water total', de), 'number', 'value', 'l', 0],
            [
                'energyKwh',
                namen.text('Energie je Programm', 'Energy per cycle', de),
                'number',
                'value.power.consumption',
                'kWh',
                0,
            ],
            ['waterL', namen.text('Wasser je Programm', 'Water per cycle', de), 'number', 'value', 'l', 0],
            [
                'durationMin',
                namen.text('Dauer je Programm', 'Duration per cycle', de),
                'number',
                'value.interval',
                'min',
                0,
            ],
            // Startzeitpunkt des laufenden Programms - er ueberlebt einen Neustart des Adapters,
            // damit die Zyklusdauer danach nicht von vorn zaehlt (siehe trackCycle).
            [
                ids.HISTORY.runningSince,
                namen.text('Laufendes Programm seit', 'Current cycle started', de),
                'number',
                'date',
                '',
                0,
            ], // Beschreibung siehe BESCHREIBUNGEN
            // Der Zaehlerstand der Messsteckdose beim Programmstart - aus demselben Grund
            // dauerhaft: Ohne ihn kann am Programmende kein Verbrauch gebildet werden.
            [
                ids.HISTORY.meterAtStart,
                namen.text('Zaehlerstand bei Programmstart', 'Meter reading at cycle start', de),
                'number',
                'value.power.consumption',
                'Wh',
                0,
            ],
        ];
        for (const [sub, name, typ, rolle, einheit, def] of defs) {
            const hDesc = namen.beschreibung(`history.${sub}`, de); // Schluessel = tatsaechliche ID
            await this.objektNachziehen(`${deviceId}.history.${sub}`, {
                type: 'state',
                common: Object.assign(
                    { name, type: typ, role: rolle, unit: einheit || undefined, def, read: true, write: false },
                    hDesc ? { desc: hDesc } : {},
                ),
                native: {},
            });
        }
        /*
         * Den Namen der Betriebsstunden auch dann nachziehen, wenn das Geraet gerade keine meldet.
         *
         * Der Datenpunkt wird sonst nur beim Lesen der Stunden erweitert. Ein vorhandener behielt
         * so seinen alten, nur zweisprachigen Namen, bis das Geraet wieder lief - die Objektpruefung
         * des PR #6471 fand das am 11.09.2026 an der ausgeschalteten Spuelmaschine.
         */
        const stunden = await this.getObjectAsync(`${deviceId}.info.operatingHours`);
        if (stunden) {
            const soll = { common: { name: namen.text('Betriebsstunden gesamt', 'Total operating hours', de) } };
            if (mussNachziehen(stunden, soll)) {
                await this.extendObjectAsync(`${deviceId}.info.operatingHours`, soll);
            }
        }
        this._histCreated[deviceId] = true;
    }

    /**
     * Abstand bis zur naechsten Abfrage EINES Geraets: kurz, solange es laeuft, sonst der Ruhetakt.
     *
     * Bis 0.3.45 galt der kurze Takt fuer ALLE Geraete, sobald eines lief - backte der Ofen,
     * wurden Wasch- und Spuelmaschine im Minutentakt mitgefragt, obwohl sie aus waren. Ein
     * XKM-Modul bedient nur eine Verbindung; jede ueberfluessige Frage nimmt der Miele-App
     * einen Zeitschlitz weg.
     *
     * @param dev Geraeteeintrag aus this.devices
     */
    abstandFuer(dev) {
        return takt.abstand(
            dev,
            MieleLocal.intervallMs(this.config.activePollInterval, 5, 1),
            MieleLocal.intervallMs(this.config.pollInterval, 15, 1),
        );
    }

    schedulePoll(immediate = false) {
        if (this.pollTimer) {
            this.clearTimeout(this.pollTimer);
        }
        // Geweckt wird zur naechsten faelligen Abfrage irgendeines Geraets; pollAll(true) fragt
        // dann nur die faelligen. Ein Geraet ohne Termin (neu gefunden) ist sofort faellig.
        const interval = takt.weckAbstand(
            Object.values(this.devices),
            Date.now(),
            MieleLocal.intervallMs(this.config.pollInterval, 15, 1),
        );
        const run = async () => {
            if (this.stopping) {
                return;
            }
            // Ein sofortiger Durchgang (nach einem Schreibbefehl) fragt alle, sonst nur die faelligen.
            await this.pollAll(!immediate);
            this.schedulePoll(false);
        };
        const nextDelayMs = immediate ? 100 : interval;
        // Nach einem Schreibbefehl kurz pausieren (Gerät bearbeitet nur eine Anfrage,
        // und der neue Zustand steht erst nach kurzer Zeit im /State).
        const effective = Math.max(nextDelayMs, (this.pausePollUntil || 0) - Date.now());
        this.pollTimer = this.setTimeout(run, effective);
    }

    /**
     * Wie oft ein Gerät den Eco-Leaf verneinen muss, bevor der Adapter aufhört zu fragen.
     *
     * Vorher fragte er unbeirrt weiter: an einem Vormittag 651 Absagen vom Backofen (HTTP 404)
     * und 651 von der Spülmaschine (HTTP 500) - für Werte, die diese Modelle gar nicht führen.
     * Jede Anfrage belegt das XKM-Modul, das ohnehin nur eine gleichzeitig beantwortet.
     *
     * Mehrfach und nicht sofort, weil ein einzelner Fehlschlag auch am Zeitpunkt liegen kann.
     */
    static get ECO_ABSAGEN_MAX() {
        return 3;
    }

    /**
     * Siehe lib/eco.js - die Regel steht dort, damit sie ohne Adapter pruefbar ist.
     *
     * @param deviceId Geraete-ID
     * @param dev Laufzeitzustand des Geraets
     */
    ecoAbfragenSinnvoll(deviceId, dev) {
        if (!this._ecoErkundet) {
            this._ecoErkundet = {};
        }
        return ecoRegel.abfragenSinnvoll(this._ecoErkundet[deviceId], dev);
    }

    /**
     * Sagt das Gerät "diesen Datenpunkt gibt es hier nicht"?
     *
     * Nur 404 (Leaf unbekannt) und 501 (nicht unterstützt) sind eine Aussage über das Modell.
     * 500 dagegen heißt "beim Lesen ist etwas schiefgegangen" - die Spülmaschine liefert das
     * im Aus-Zustand, im laufenden Betrieb kann derselbe Leaf antworten. Und Zeitüberschreitungen
     * oder Verbindungsfehler sagen über die Fähigkeiten des Geräts gar nichts.
     *
     * @param status Statuscode der Antwort
     */
    static kenntLeafNicht(status) {
        return status === 404 || status === 501;
    }

    /** EcoFeedback (Energie/Wasser) aus DOP2-Leaf 2/6195 lesen – nur wo verfügbar. */
    /**
     * Den Schlussstand direkt nach dem Programmende abholen.
     *
     * Der regulaere Eco-Takt reicht dafuer nicht. Er laeuft in ecoInterval-Abstaenden - hier
     * 600 Sekunden -, der Nachlauf dauert zehn Minuten: In das Fenster faellt hoechstens eine
     * Abfrage, und die kommt oft zu spaet. Die Maschine schaltet nach dem Programm ab, und ein
     * schlafendes Geraet beantwortet das Leaf gar nicht mehr (HTTP 500). Der Schlusswert war
     * damit regelmaessig nicht zu holen: Beim Waschgang vom 29.08.2026 stammte der letzte
     * Feldsatz von 09:15, das Programm endete um 09:20 - der Endstand wurde nie gelesen, und
     * in der Historie stand weiter das Ergebnis des Vorlaufs.
     *
     * Deshalb hier ein eigener, kurzer Takt, ausgeloest vom Statuswechsel selbst. Drei
     * Versuche in den ersten zwei Minuten, solange das Geraet sicher noch wach ist. Das sind
     * drei zusaetzliche Anfragen je Waschgang - die Stelle, an der sie den Unterschied machen.
     */
    /**
     * Engmaschig ablesen, solange die Restzeit zur Neige geht.
     *
     * WARUM DER REGULAERE TAKT NICHT REICHT. Er steht auf zehn Minuten. Bei einem langen
     * Programm faellt das nicht auf; bei einem kurzen entscheidet es ueber den Endwert. Am
     * 10.09.2026 an der WCR860 belegt: "Seide" lief von 17:10 bis 17:45, abgelesen wurde um
     * 17:16, 17:26 und 17:36. Die letzte Ablesung lag neun Minuten vor Schluss und stand bei
     * 20,77 l - gebraucht hatte das Programm 31 l. Um 17:46 war der Zaehler schon zurueck
     * auf 0.
     *
     * WARUM NICHT ecoSchlussstandHolen. Der greift erst nach dem Statuswechsel und ist damit
     * immer zu spaet: Zu diesem Zeitpunkt steht im Leaf die Null. Er bleibt als zweites Netz
     * fuer Geraete, die ihre Zaehler laenger halten - den Endwert holt aber nur dieser Takt.
     *
     * Er endet von selbst, sobald das Programm nicht mehr laeuft.
     */
    /**
     * Ein eingestelltes Intervall in Millisekunden - und niemals ausserhalb dessen, was
     * setTimeout/setInterval verkraften.
     *
     * WARUM DAS NOETIG IST. Node behandelt Verzoegerungen ueber 2.147.483.647 ms (rund 24,8
     * Tage) nicht etwa als "sehr lang", sondern laesst den Timer SOFORT feuern - aus einer
     * Einstellung, die "selten" heissen sollte, wird eine Dauerschleife. Die Eingabefelder im
     * Admin begrenzen die Werte zwar, aber diese Grenze ist nur die Oberflaeche: Wer die
     * Instanzeinstellungen ueber die Objektverwaltung oder die API schreibt, geht daran vorbei.
     * Eine Grenze, die nur in der Maske steht, ist keine.
     *
     * Nach unten gilt dasselbe in klein: Eine 0 aus einer halb ausgefuellten Konfiguration
     * wuerde den Adapter das Geraet in Endlosschleife fragen lassen.
     *
     * @param {number}  wert      Wert aus der Konfiguration, in Sekunden (oder [einheitMs])
     * @param {number}  vorgabe   Ersatz, wenn nichts Brauchbares eingestellt ist
     * @param {number}  minSek    Untergrenze in Sekunden
     * @param {number}  [einheitMs]  Umrechnung der Einheit, z. B. 60000 fuer Minuten
     */
    /**
     * Eine wiederkehrende Aufgabe, deren naechster Lauf erst NACH dem Ende des vorigen geplant wird.
     *
     * Bis 0.3.44 liefen diese Nebenschleifen ueber setInterval (Review 03.10.2026): Braucht ein
     * Durchlauf laenger als der Takt - etwa weil ein Geraet nicht antwortet und jede Anfrage bis
     * zum Zeitlimit wartet -, startete der naechste, bevor der vorige fertig war, und die Anfragen
     * stauten sich am Modul. Jetzt gibt es nie zwei Laeufe derselben Aufgabe gleichzeitig.
     *
     * @param {string} name Feld, in dem der Timer steht (fuer clearTimeout in onUnload)
     * @param {() => (void | Promise<void>)} aufgabe die Aufgabe; darf ein Promise liefern
     * @param {number} abstandMs Pause zwischen Ende eines Laufs und Beginn des naechsten
     */
    schleife(name, aufgabe, abstandMs) {
        const lauf = async () => {
            try {
                await aufgabe();
            } catch (e) {
                this.log.debug(`${name}: ${e.message}`);
            }
            if (!this.stopping) {
                this[name] = this.setTimeout(lauf, abstandMs);
            }
        };
        this[name] = this.setTimeout(lauf, abstandMs);
    }

    static intervallMs(wert, vorgabe, minSek, einheitMs = 1000) {
        const zahl = Number(wert);
        const sek = Number.isFinite(zahl) && zahl > 0 ? zahl : vorgabe;
        const begrenzt = Math.max(minSek, sek);
        return Math.min(begrenzt * einheitMs, TIMER_MAX_MS);
    }

    /**
     * Gibt es bei diesem Geraet nichts mehr zu holen?
     *
     * Wahr, wenn das Eco-Leaf (2/6195) UND beide Kontext-Leafs (2/1585, 2/391) dreimal mit
     * "kenne ich nicht" abgesagt haben. pollEco fragt dann ohnehin nichts mehr ab - Endspurt-
     * Takt und Schlussablesung wuerden nur Logzeilen ohne jede Anfrage erzeugen (Forum 15.11.,
     * WWG760: "final phase ... reading every 60 s" nach "no longer queried").
     *
     * @param deviceId Geraete-ID
     * @returns {boolean} true, wenn keine Verbrauchsquelle mehr abgefragt wird
     */
    ecoNichtsMehrZuHolen(deviceId) {
        const k = this._kontextAbsagen || {};
        return ecoRegel.nichtsMehrZuHolen(
            this._ecoAbsagen && this._ecoAbsagen[deviceId],
            k[`${deviceId}:${ECO_KONTEXT_LEAF.attr}`],
            k[`${deviceId}:${KONTEXT_ERSATZ_LEAF.attr}`],
            MieleLocal.ECO_ABSAGEN_MAX,
        );
    }

    async ecoEndspurtPruefen(deviceId, statusVal) {
        const dev = this.devices && this.devices[deviceId];
        if (!dev) {
            return;
        }
        if (this.ecoNichtsMehrZuHolen(deviceId)) {
            if (dev.ecoEndspurtTimer) {
                this.clearInterval(dev.ecoEndspurtTimer);
                dev.ecoEndspurtTimer = null;
            }
            return;
        }
        const rest = await this.getStateAsync(`${deviceId}.state.remainingMinutes`);
        const restMin = rest && typeof rest.val === 'number' ? rest.val : null;
        const soll = ecoRegel.imEndspurt(statusVal, restMin);

        if (soll && !dev.ecoEndspurtTimer) {
            this.log.debug(
                `Eco ${deviceId}: final phase - ${restMin} min left, ` +
                    `reading every ${ecoRegel.ENDSPURT_TAKT_MS / 1000} s now`,
            );
            dev.ecoEndspurtTimer = this.setInterval(() => {
                this.pollEco().catch(e => this.log.debug(`Eco ${deviceId}: final-phase reading failed - ${e.message}`));
            }, ecoRegel.ENDSPURT_TAKT_MS);
        } else if (!soll && dev.ecoEndspurtTimer) {
            this.clearInterval(dev.ecoEndspurtTimer);
            dev.ecoEndspurtTimer = null;
            this.log.debug(`Eco ${deviceId}: final phase ended`);
        }
    }

    ecoSchlussstandHolen(deviceId) {
        const dev = this.devices && this.devices[deviceId];
        if (!dev || dev.ecoSchlussLaeuft) {
            return;
        }
        dev.ecoSchlussLaeuft = true;
        const abstaende = [15000, 45000, 120000];
        abstaende.forEach((ms, i) => {
            this.setTimeout(() => {
                // Hat der Nachlauf inzwischen einen stabilen Wert gesehen, ist nichts mehr zu holen.
                if (!dev.ecoNachlaufBis) {
                    return;
                }
                this.log.debug(`Eco ${deviceId}: final reading attempt ${i + 1} of ${abstaende.length}`);
                this.pollEco().catch(e => this.log.debug(`Eco ${deviceId}: attempt failed - ${e.message}`));
                if (i === abstaende.length - 1) {
                    dev.ecoSchlussLaeuft = false;
                }
            }, ms);
        });
    }

    /**
     * Den Geraetekontext holen - 2/1585 und ersatzweise 2/391 -, UNABHAENGIG vom Eco-Leaf.
     *
     * BIS 0.5.2 HING DAS AM ECO-LEAF. ecoKontextLesen lief nur, wenn 2/6195 vorher mit 200
     * geantwortet hatte. Gerade die Geraete, fuer die 2/1585 die einzige Verbrauchsquelle waere -
     * Spuelmaschinen und Trockner, die 2/6195 nicht kennen -, wurden damit nie gefragt.
     *
     * DREI ABSAGEN, DANN RUHE - je Adresse. Ein 404/501 heisst "dieses Modell kennt den Leaf
     * nicht", und das aendert sich nicht mehr. Der Zaehler lebt nur im Arbeitsspeicher; nach einem
     * Neustart wird erneut geprueft, falls inzwischen eine neue Firmware auf dem Modul liegt.
     *
     * HOECHSTENS EINMAL JE MINUTE und nur, wenn auch das Eco-Leaf gefragt wuerde (Geraet wach
     * oder erste Erkundung nach dem Start). Das Modul bedient nur eine Verbindung.
     *
     * 2/391 traegt laut Namenstabelle ebenfalls einen DeviceContext. Seine Werte werden nur
     * geschrieben, wenn 2/1585 nichts liefert - sonst stuenden zwei Quellen in denselben
     * Datenpunkten und wechselten sich ab.
     *
     * @param deviceId Geraete-ID
     * @param dev Laufzeitzustand des Geraets
     * @param {boolean} [erzwingen] ohne Minutensperre (Programmstart/-ende)
     */
    async kontextAbfragen(deviceId, dev, erzwingen = false) {
        if (!this._kontextZuletzt) {
            this._kontextZuletzt = {};
        }
        if (!erzwingen && Date.now() - (this._kontextZuletzt[deviceId] || 0) < 60000) {
            return;
        }
        this._kontextZuletzt[deviceId] = Date.now();
        const ergebnis = await this.kontextLeafLesen(deviceId, dev, ECO_KONTEXT_LEAF, true);
        if (!ergebnis.geliefert) {
            await this.kontextLeafLesen(deviceId, dev, KONTEXT_ERSATZ_LEAF, true);
        } else if (!dev.kontextErsatzErkundet) {
            // Einmal je Adapterlauf zur Erkundung mitlesen, nichts schreiben (siehe oben).
            dev.kontextErsatzErkundet = true;
            await this.kontextLeafLesen(deviceId, dev, KONTEXT_ERSATZ_LEAF, false);
        }
    }

    /**
     * Ein Kontext-Leaf lesen, protokollieren und - wenn gewuenscht - als Datenpunkte schreiben.
     *
     * @param deviceId Geraete-ID
     * @param dev Laufzeitzustand des Geraets
     * @param {{unit: number, attr: number}} adresse 2/1585 oder 2/391
     * @param {boolean} schreiben Datenpunkte schreiben
     * @returns {Promise<{geliefert: boolean}>} ob das Leaf geantwortet hat
     */
    async kontextLeafLesen(deviceId, dev, adresse, schreiben) {
        const leaf = `${adresse.unit}/${adresse.attr}`;
        const schluessel = `${deviceId}:${adresse.attr}`;
        if (!this._kontextAbsagen) {
            this._kontextAbsagen = {};
        }
        const nichts = { geliefert: false };
        if ((this._kontextAbsagen[schluessel] || 0) >= MieleLocal.ECO_ABSAGEN_MAX) {
            return nichts;
        }
        const wer = this.kennung(deviceId);
        let fields;
        try {
            const res = await dev.api.readDop2(dev.route, adresse.unit, adresse.attr);
            if (res.status !== 200 || !res.headers['x-signature']) {
                let zusatz = '';
                if (MieleLocal.kenntLeafNicht(res.status)) {
                    const n = (this._kontextAbsagen[schluessel] = (this._kontextAbsagen[schluessel] || 0) + 1);
                    zusatz = ` (${n}/${MieleLocal.ECO_ABSAGEN_MAX})`;
                    if (n >= MieleLocal.ECO_ABSAGEN_MAX) {
                        zusatz += ' - this model does not know the leaf, no longer queried';
                    }
                }
                this.log.debug(`Context ${wer}: ${leaf} HTTP ${res.status}${zusatz}`);
                return nichts;
            }
            ({ fields } = dop2.parseLeaf(this.mc.decryptResponse(res.headers['x-signature'], res.body)));
        } catch (e) {
            this.log.debug(`Context ${wer}: ${leaf} - ${e.message}`);
            return nichts;
        }
        this._kontextAbsagen[schluessel] = 0;
        const a = geraetekontext.auswerten(fields);
        this.log.debug(
            `Context ${wer}: ${leaf} HTTP 200, ${Object.keys(fields).length} fields - ` +
                `${geraetekontext.protokollZeile(a)}${schreiben ? '' : ' (not written, 2/1585 answers)'}`,
        );
        if (schreiben) {
            await this.geraeteWerteSchreiben(deviceId, leaf, fields);
            // Lebenszaehler fuer den Verbrauch je Programm - siehe kontextVerbrauchBuchen.
            if (a.energieGesamtWh != null || a.wasserGesamtL != null) {
                dev.kontextZaehler = { energieWh: a.energieGesamtWh, wasserL: a.wasserGesamtL, zeit: Date.now() };
            }
        }
        return { geliefert: true };
    }

    /**
     * Den Stand der Lebenszaehler aus 2/1585 (Feld 6.5/6.6) - frisch gelesen, wenn moeglich.
     *
     * @param deviceId Geraete-ID
     * @param dev Laufzeitzustand des Geraets
     * @returns {Promise<{energieWh: number|null, wasserL: number|null, zeit: number}|null>} Stand oder null
     */
    async kontextZaehlerStand(deviceId, dev) {
        await this.kontextAbfragen(deviceId, dev, true).catch(() => {});
        return dev.kontextZaehler ? Object.assign({}, dev.kontextZaehler) : null;
    }

    /**
     * Verbrauch eines abgeschlossenen Programms aus den Lebenszaehlern des Geraets buchen.
     *
     * WARUM. Die Spuelmaschine G5840 beantwortet 2/6195 nicht, fuehrt aber unter 2/1585 Feld 6.5/6.6
     * Lebenszaehler fuer Energie (Einheitentyp 121 = Wh) und Wasser (44 = l) - am 13.11.2026 zum
     * ersten Mal gelesen. Die Differenz zwischen Programmstart und -ende ist der Verbrauch dieses
     * Programms, gemessen vom Geraet selbst. Bei der Waschmaschine kommt dieselbe Differenz als
     * Vergleichswert in den Datensatz, ersetzt aber F21/F25 nicht.
     *
     * @param deviceId Geraete-ID
     * @param dev Laufzeitzustand des Geraets
     * @param {object} offen der zu Ende gehende Zyklus (kontextStart)
     * @param {object} eintrag der Zyklus-Eintrag, wird ergaenzt
     */
    async kontextVerbrauchBuchen(deviceId, dev, offen, eintrag) {
        if (!dev || !offen || !offen.kontextStart) {
            return;
        }
        const ende = await this.kontextZaehlerStand(deviceId, dev);
        const v = geraetekontext.verbrauch(offen.kontextStart, ende);
        const wer = this.kennung(deviceId);
        if (!v) {
            this.log.debug(`Context ${wer}: no consumption from the lifetime counters (start or end missing)`);
            return;
        }
        eintrag.geraetZaehler = v;
        this.log.info(
            `${wer}: consumption from the appliance counters (2/1585) - ` +
                `${v.energieWh == null ? '-' : `${v.energieWh} Wh`}, ${v.wasserL == null ? '-' : `${v.wasserL} l`}`,
        );
        // Nur dort eintragen, wo der Adapter sonst nichts hat (Geraete ohne 2/6195).
        const energie = eintrag.energyKwh == null && v.energieWh != null;
        const wasser = eintrag.waterL == null && v.wasserL != null;
        if (!energie && !wasser) {
            return;
        }
        dev.ecoAmtlichEnergie = energie;
        await this.ensureEcoObjects(deviceId);
        await this.setStateChangedAsync(`${deviceId}.eco.source`, {
            val: 'Appliance (lifetime counters 2/1585)',
            ack: true,
        });
        if (energie) {
            eintrag.energyKwh = Math.round(v.energieWh) / 1000;
            await this.setStateAsync(`${deviceId}.eco.energyWh`, { val: v.energieWh, ack: true });
            await this.setStateAsync(`${deviceId}.eco.energy`, { val: eintrag.energyKwh, ack: true });
        }
        if (wasser) {
            eintrag.waterL = v.wasserL;
            await this.setStateAsync(`${deviceId}.eco.water`, { val: v.wasserL, ack: true });
        }
    }

    async pollEco() {
        if (!this._ecoAbsagen) {
            this._ecoAbsagen = {};
        }
        for (const [deviceId, dev] of Object.entries(this.devices)) {
            // Schlafende Geraete nicht behelligen - siehe ecoAbfragenSinnvoll.
            if (!this.ecoAbfragenSinnvoll(deviceId, dev)) {
                continue;
            }
            this._ecoErkundet[deviceId] = true;
            const wer = this.kennung(deviceId);
            /*
             * Zuerst der Geraetekontext (2/1585, ersatzweise 2/391) - UNABHAENGIG vom Eco-Leaf.
             * Bis 0.5.2 lief er nur nach einer erfolgreichen Antwort auf 2/6195 und erreichte
             * damit gerade die Geraete nie, die 2/6195 nicht kennen. Siehe kontextAbfragen.
             */
            await this.kontextAbfragen(deviceId, dev).catch(e => this.log.debug(`Context ${wer}: ${e.message}`));
            // Geräte ohne Eco-Leaf nicht endlos fragen. Der Zähler lebt nur im Arbeitsspeicher:
            // nach einem Neustart wird erneut geprüft, falls ein Gerät inzwischen mehr kann.
            if ((this._ecoAbsagen[deviceId] || 0) >= MieleLocal.ECO_ABSAGEN_MAX) {
                continue;
            }
            // Ein 500er sagt nichts über das Modell aus - die Spülmaschine antwortet so im
            // Aus-Zustand. Solche Geräte werden weiter gefragt, nur eben seltener.
            if (this._ecoSelten && this._ecoSelten[deviceId] && Date.now() < this._ecoSelten[deviceId]) {
                continue;
            }
            let plain;
            try {
                const res = await dev.api.readDop2(dev.route, ECO_LEAF.unit, ECO_LEAF.attr);
                if (res.status !== 200 || !res.headers['x-signature']) {
                    // Nur eine echte Absage des Geräts zählt mit; ein Lesefehler bleibt ein
                    // Lesefehler und darf die Abfrage nicht dauerhaft beenden.
                    let schluss = '';
                    if (MieleLocal.kenntLeafNicht(res.status)) {
                        this._ecoAbsagen[deviceId] = (this._ecoAbsagen[deviceId] || 0) + 1;
                        if (this._ecoAbsagen[deviceId] >= MieleLocal.ECO_ABSAGEN_MAX) {
                            schluss = ' - this model has no EcoFeedback, no longer queried';
                            await this.removeEcoObjects(deviceId);
                        }
                    }
                    // Ohne diese Meldung bricht die Eco-Abfrage lautlos ab, und man sucht die
                    // Ursache im Adapter statt beim Gerät. Nicht jedes Modell hat den Leaf.
                    if (!MieleLocal.kenntLeafNicht(res.status)) {
                        // Nicht ganz aufgeben, aber die nächsten fünf Minuten in Ruhe lassen.
                        if (!this._ecoSelten) {
                            this._ecoSelten = {};
                        }
                        this._ecoSelten[deviceId] = Date.now() + 5 * 60 * 1000;
                    }
                    this.log.debug(`Eco ${wer}: 2/6195 HTTP ${res.status} - no eco leaf${schluss}`);
                    continue;
                }
                plain = this.mc.decryptResponse(res.headers['x-signature'], res.body);
            } catch (e) {
                this.log.debug(`Eco ${wer}: 2/6195 - ${e.message}`);
                continue;
            }
            let fields;
            try {
                ({ fields } = dop2.parseLeaf(plain));
            } catch (e) {
                this.log.debug(`Eco ${wer}: 2/6195 parse error ${e.message}`);
                continue;
            }
            this.log.debug(`Eco ${wer}: 2/6195 HTTP 200 - ${ecoRegel.prozessZeile(fields)}`);
            // Auch die uebrigen Felder dieses Leaf sind Messwerte - sie kosten keinen weiteren
            // Abruf, weil der Leaf ohnehin gerade gelesen wurde.
            await this.geraeteWerteSchreiben(deviceId, `${ECO_LEAF.unit}/${ECO_LEAF.attr}`, fields);
            // Antwortet das Gerät wieder, zählt die Absagenreihe von vorn.
            this._ecoAbsagen[deviceId] = 0;
            if (this._ecoSelten) {
                delete this._ecoSelten[deviceId];
            }
            // Indizes und Teiler lassen sich je Anlage überschreiben - bei einem anderen
            // Modell sitzen die Felder woanders, und niemand soll dafür den Adapter ändern
            // müssen.
            const eco = dop2.ecoValues(
                fields,
                this.config.ecoEnergyIdx || ECO_ENERGY_IDX,
                this.config.ecoWaterIdx || ECO_WATER_IDX,
                Number(this.config.ecoWaterDiv) > 0 ? Number(this.config.ecoWaterDiv) : ECO_WATER_DIV,
            );
            /*
             * Das EcoFeedback des Geraets (2/1585 Feld 6.3/6.4) ersetzt diese Werte NICHT mehr.
             *
             * Bis 0.5.2 stand hier "das Geraet hat Vorrang" - entworfen, ohne dass je ein Geraet
             * 2/1585 beantwortet hatte. Seit dem 13.11.2026 antwortet die WCR860, und es zeigt
             * sich: 6.3/6.4 sind die Werte des LETZTEN, abgeschlossenen Programms. Mitten im Lauf
             * haette eco.water damit 27 l (Vorlauf) statt der laufenden 74 l gezeigt, und die
             * Endwert-Regeln (ecoRegel.ablesungBewerten) waeren ausgehebelt. Die Geraetewerte
             * stehen unter detail.ecoFeedback; den Verbrauch je Programm aus den Lebenszaehlern
             * rechnet trackCycle (kontextVerbrauchBuchen).
             */
            if (eco.energyWh == null && eco.waterL == null) {
                continue;
            }

            await this.ensureEcoObjects(deviceId);
            await this.ensureSammlungObjects(deviceId);
            /*
             * Der Inhalt eines Datenpunkts ist ein Text, kein Sprachobjekt - und Texte in
             * Datenpunkten sind englisch (Review 27.09.2026: Werte entweder englisch oder i18n,
             * ein Wert kann aber kein i18n-Objekt sein). Bis 0.3.44 stand hier bei deutscher
             * Einstellung "Gerät"/"Durchflusszähler" unter der ID eco.quelle.
             */
            await this.setStateChangedAsync(`${deviceId}.eco.source`, {
                val: 'Adapter (flow meter)',
                ack: true,
            });

            /*
             * Hat das Geraet seine Zaehler schon zurueckgesetzt?
             *
             * "Laeuft" aus zwei Quellen: dev.ecoLaeuft wird erst gesetzt, wenn der Status
             * einmal gepollt wurde - nach einem Neustart oder einer Konfigurationsaenderung
             * steht dort zunaechst nichts. Die Festhalte-Regel griff dann faelschlich und liess
             * einen veralteten Wert stehen, obwohl das Geraet mitten im Programm war. Der
             * Statuscode aus dem Datenpunkt ist unabhaengig davon vorhanden (5 = in Betrieb,
             * 6 = Pause).
             *
             * Steht das Geraet und meldet das Wasserfeld 0, dann ist der Zaehler zurueckgesetzt
             * und diese Ablesung traegt den Verbrauch des Laufs nicht mehr.
             */
            const st = await this.getStateAsync(`${deviceId}.state.status`);
            const laeuftLautStatus = !!(st && (st.val === 5 || st.val === 6));
            const laeuft = !!(dev && dev.ecoLaeuft) || laeuftLautStatus;
            const zurueckgesetzt = !laeuft && eco.waterL === 0;
            /*
             * Rohfelder mitschreiben - freiwillig, standardmäßig aus.
             *
             * Warum es das gibt: Die Feldindizes des Eco-Leaf unterscheiden sich je Baureihe.
             * Bei der WCR860 stehen Energie auf 25 und Wasser auf 40; ob das bei anderen
             * Modellen ebenso ist, weiß niemand, der das Gerät nicht hat. Diese Waschmaschine
             * meldete über drei völlig verschiedene Programme hinweg denselben Wasserwert -
             * 95,3 l bei Seide (36 min), Pflegeleicht (162 min) und Baumwolle (214 min). Ein
             * Programmverbrauch ist das nicht; entweder steht in Feld 40 etwas anderes, oder
             * das Gerät schreibt es nicht fort.
             *
             * Nachsehen lässt sich das nur im laufenden Programm - im Standby beantwortet das
             * Gerät den Leaf gar nicht (HTTP 500). Mit dieser Option schreibt der Adapter bei
             * jedem Abruf alle Felder mit; nach einem Programmlauf ist ablesbar, welches Feld
             * mitsteigt und danach stehen bleibt.
             *
             * Datenschutz: Die Zahlen bleiben in der eigenen ioBroker-Instanz. Der Adapter
             * versendet nichts und wertet nichts aus. Wer sie teilen möchte, kopiert den
             * Datenpunkt selbst - deshalb ist die Option abschaltbar und aus, solange niemand
             * sie einschaltet.
             */
            if (this.config.ecoRawFields) {
                /*
                 * Dieselbe Halteregel wie fuer eco.water - und aus demselben Grund.
                 *
                 * Am 08.09.2026 an 25 gesammelten Zyklen der WCR860 nachgezaehlt: In vier davon
                 * stand das Wasser-Rohfeld auf 0, waehrend die Cloud fuer denselben Lauf 17 bis
                 * 31 Liter meldete. Es waren nicht alle Felder leer - die Beschreibungsfelder
                 * standen weiter da, nur die Verbrauchsfelder waren zurueckgesetzt. Der Abruf
                 * hatte das Programmende getroffen.
                 *
                 * eco.water war dagegen geschuetzt und stand richtig. Die Sammlung liest aber
                 * eco.fieldsJson, nicht eco.water - und bekam so vier Datensaetze der Form
                 * "Rohwert 0 gegen 31 Liter". Das sind achtzehn Prozent der eigenen Daten, und
                 * sie sind nicht nur wertlos, sondern schaedlich: Feld 60 der WCR860 ist genau
                 * in diesen vier Zyklen ungleich null und sah dadurch wie ein perfekter
                 * Energiezaehler aus (drei Zyklen, 0,0 Prozent). Es ist keiner.
                 */
                const vorherige = await this.getStateAsync(`${deviceId}.eco.fieldsJson`);
                const hatteWerte = !!(
                    vorherige &&
                    typeof vorherige.val === 'string' &&
                    vorherige.val.length > 2 &&
                    vorherige.val !== '{}'
                );
                if (zurueckgesetzt && hatteWerte) {
                    this.log.debug(`Eco ${deviceId}: raw fields reset, ` + 'the values of the last programme are kept');
                } else {
                    const alleFelder = {};
                    for (const idx of Object.keys(fields)) {
                        const v = dop2.interpValue(fields, Number(idx));
                        if (v != null) {
                            alleFelder[idx] = Number(v);
                        }
                    }
                    // Den Endstand der Antriebsenergie (F16) halten - siehe ecoRegel.endstandHalten.
                    let altFelder = null;
                    try {
                        altFelder = hatteWerte ? JSON.parse(vorherige.val) : null;
                    } catch {
                        altFelder = null;
                    }
                    const { werte, gehalten } = ecoRegel.endstandHalten(altFelder, alleFelder, laeuft);
                    if (gehalten.length) {
                        this.log.debug(
                            `Eco ${wer}: field ${gehalten.join(', ')} reset to 0 after the programme, ` +
                                'final value kept in fieldsJson',
                        );
                    }
                    await this.setStateAsync(`${deviceId}.eco.fieldsJson`, {
                        val: JSON.stringify(werte),
                        ack: true,
                    });
                }
            }
            if (eco.energyWh != null) {
                await this.setStateAsync(`${deviceId}.eco.energyWh`, { val: eco.energyWh, ack: true });
                await this.setStateAsync(`${deviceId}.eco.energy`, { val: eco.energyKwh, ack: true });
            }
            /*
             * Den Wasserwert festhalten, wenn das Programm endet.
             *
             * Feld 4 traegt den Verbrauch des LAUFENDEN Programms und faellt beim Programmende
             * schlagartig auf 0 zurueck. Wer den Wert einfach durchschreibt, hat am Ende jedes
             * Waschgangs eine Null stehen - genau dann, wenn man wissen will, wie viel er
             * gebraucht hat. Am 28.08.2026 beobachtet: 17 l waehrend des Spuelens, 0 l zwei
             * Minuten spaeter.
             *
             * Deshalb wird eine Null nur uebernommen, wenn das Geraet auch wirklich laeuft.
             * Steht es, bleibt der letzte Wert groesser null stehen, bis das naechste Programm
             * beginnt und selbst hochzaehlt. Der Datenpunkt bedeutet damit: "Verbrauch des
             * laufenden oder zuletzt beendeten Programms" - dieselbe Lesart wie beim
             * Cloud-Adapter.
             */
            if (eco.waterL != null) {
                const bisher = await this.getStateAsync(`${deviceId}.eco.water`);
                const alterWert = bisher && typeof bisher.val === 'number' ? bisher.val : 0;
                const behalten = zurueckgesetzt && alterWert > 0;
                if (!behalten) {
                    /*
                     * Mitschreiben, WANN zuletzt ein echter Wert kam und was davor stand.
                     *
                     * Beides braucht der Zyklusabschluss, um zu erkennen, ob die letzte
                     * Ablesung der Endstand war oder ein Zwischenstand - siehe
                     * ecoRegel.ablesungBewerten. Nur hier, im Zweig ohne Halteregel: Ein
                     * gehaltener Wert ist keine neue Ablesung, und ihn mitzuzaehlen wuerde
                     * genau das verschleiern, worum es geht.
                     */
                    if (eco.waterL > 0) {
                        dev.ecoWasserVorletzter =
                            typeof dev.ecoWasserLetzter === 'number' ? dev.ecoWasserLetzter : null;
                        dev.ecoWasserLetzter = eco.waterL;
                        dev.ecoWasserZuletztMs = Date.now();
                    }
                    await this.setStateAsync(`${deviceId}.eco.water`, { val: eco.waterL, ack: true });
                } else {
                    this.log.debug(
                        `Eco ${deviceId}: water field reset to 0, ` +
                            `the ${alterWert} l of the last programme are kept`,
                    );
                }
            }

            // Im Nachlauf: Aendert sich nichts mehr, steht der Schlussstand fest.
            const vorher = dev.ecoNachlaufBis;
            Object.assign(dev, ecoRegel.nachlaufFortschreiben(dev, `${eco.energyWh}/${eco.waterL}`));
            if (vorher && !dev.ecoNachlaufBis) {
                this.log.debug(`Eco ${deviceId}: final reading settled (${dev.ecoLetzter}), follow-up ended`);
            }
        }
    }

    /**
     * Eco-Datenpunkte eines Geräts entfernen, das den Leaf nachweislich nicht kennt.
     *
     * Sie entstehen sonst einmalig und bleiben für immer auf 0 stehen - in der Anzeige nicht von
     * einem gemessenen "nichts verbraucht" zu unterscheiden. Entfernt wird nur, was der Adapter
     * selbst angelegt hat und was leer geblieben ist: hat ein Gerät je einen Wert geliefert,
     * bleiben die Punkte samt Historie erhalten.
     *
     * @param deviceId Geraete-ID
     */
    async removeEcoObjects(deviceId) {
        if (!this._ecoRemoved) {
            this._ecoRemoved = {};
        }
        if (this._ecoRemoved[deviceId] || (this._ecoCreated && this._ecoCreated[deviceId])) {
            return;
        }
        this._ecoRemoved[deviceId] = true;
        for (const sub of ['energy', 'energyWh', 'water']) {
            const id = `${deviceId}.eco.${sub}`;
            try {
                const obj = await this.getObjectAsync(id);
                if (!obj) {
                    continue;
                }
                const state = await this.getStateAsync(id);
                // Ein Wert ungleich 0 heißt: das Gerät konnte es doch einmal. Dann nichts löschen.
                if (state && state.val) {
                    this.log.debug(`Eco ${deviceId}: ${sub} has values, kept`);
                    continue;
                }
                await this.delObjectAsync(id);
                this.log.debug(`Eco ${deviceId}: removed empty state ${sub}`);
            } catch (e) {
                this.log.debug(`Eco ${deviceId}: ${sub} not removed (${e.message})`);
            }
        }
        try {
            const rest = await this.getAdapterObjectsAsync();
            const kinder = Object.keys(rest).filter(id => id.includes(`${deviceId}.eco.`));
            if (!kinder.length) {
                await this.delObjectAsync(`${deviceId}.eco`);
            }
        } catch (e) {
            this.log.debug(`Eco ${deviceId}: channel not removed (${e.message})`);
        }
    }

    /**
     * Die Datenpunkte der Sammlung anlegen - nur, wenn sie eingeschaltet ist.
     *
     * Zwei davon sind beschreibbar: Wer keine Cloud angebunden hat, traegt Energie und Wasser
     * nach jedem Programm von Hand aus der Miele-App ein. Der Adapter uebernimmt sie in den
     * zuletzt aufgenommenen Datensatz, sobald sie gesetzt werden.
     */
    /**
     * Die Datenpunkte der Datensammlung anlegen.
     *
     * WARUM BEDINGT. Der Kanal bringt vierzehn Datenpunkte je Geraet mit, die ausschliesslich
     * der Feldsuche dienen. Wer den Adapter nur benutzt, um seine Waschmaschine zu sehen, hatte
     * sie bisher trotzdem im Objektbaum stehen - bei drei Geraeten 42 Objekte, die nichts
     * erklaeren. Seit 0.3.37 entstehen sie nur noch, wenn sie jemand braucht.
     *
     * WARUM ZWEI SCHALTER. Die Leaf-Suche haengt an `leafScanAuto` und laesst sich unabhaengig
     * von der Datensammlung einschalten. Stuende hier nur `collectorActive`, liefe sie ins Leere:
     * Sie schreibt nach `sammlung.leafScan*`, und ein setState auf ein nicht vorhandenes Objekt
     * verpufft mit einer Warnung im Protokoll, die niemand liest.
     *
     * @param {string} deviceId Geraete-ID
     * @param {boolean} [erzwingen] Von den Diagnosefunktionen selbst gesetzt: Sie schreiben in
     *   den Kanal und muessen ihn deshalb mitbringen duerfen, auch wenn beide Schalter aus sind
     *   (etwa beim von Hand gedrueckten Scan).
     */
    async ensureSammlungObjects(deviceId, erzwingen) {
        if (!erzwingen && !this.config.collectorActive && !this.config.leafScanAuto) {
            return;
        }
        if (!this._sammlungCreated) {
            this._sammlungCreated = {};
        }
        if (this._sammlungCreated[deviceId]) {
            return;
        }
        const de = this.config.germanNames !== false;

        const kanalDesc = namen.beschreibung(ids.KANAL.collection, de);
        await this.extendObjectAsync(ids.kanal(deviceId), {
            type: 'channel',
            common: Object.assign(
                {
                    name: namen.text('Datensammlung (Feldzuordnung)', 'Data collection (field mapping)', de),
                },
                kanalDesc ? { desc: kanalDesc } : {},
            ),
            native: {},
        });
        const felder = [
            [
                ids.SAMMLUNG.records,
                'Gesammelte Datensaetze (JSON)',
                'Collected records (JSON)',
                'string',
                'json',
                '',
                false,
            ],
            [ids.SAMMLUNG.cycles, 'Anzahl gesammelter Zyklen', 'Collected cycles', 'number', 'value', '', false],
            [ids.SAMMLUNG.progress, 'Was noch fehlt', 'What is still missing', 'string', 'text', '', false],
            // Das Ergebnis der Auswertung im Klartext - siehe lib/feldsuche.js. Der einzige
            // Datenpunkt hier, den man wirklich lesen muss: Er sagt, ob die eingestellte
            // Feldzuordnung zu den Vergleichswerten passt.
            [
                ids.SAMMLUNG.finding,
                'Welches Feld passt (Auswertung)',
                'Which field matches (analysis)',
                'string',
                'text',
                '',
                false,
            ],
            // Die laufende Kontrolle der eingestellten Zuordnung - siehe lib/kontrolle.js.
            [
                ids.SAMMLUNG.check,
                'Stimmt die eingestellte Zuordnung noch?',
                'Is the configured mapping still correct?',
                'string',
                'text',
                '',
                false,
            ],
            [
                ids.SAMMLUNG.checkJson,
                'Vergleiche im Verlauf (JSON)',
                'Comparisons over time (JSON)',
                'string',
                'json',
                '',
                false,
            ],
            /*
             * Der Leaf-Scan - siehe lib/leafscan.js.
             *
             * ROLLE "switch", NICHT "button". Ein Knopf loest aus und faellt zurueck; dieser
             * Schalter BLEIBT stehen, solange die Suche laeuft, und der Dauerlauf fragt ihn bei
             * jedem Schritt ab (scanSchritt). Umlegen heisst also "suchen, bis fertig",
             * nicht "einen Durchgang ausloesen".
             *
             * Die Objektpruefung des Aufnahmeantrags hat das am 19.09.2026 aufgedeckt: Ein
             * "button" darf nicht lesbar sein (E1010), und genau lesbar muss dieser Punkt sein -
             * sonst wuesste der Dauerlauf nicht, ob er weitermachen soll. Die Rolle war falsch,
             * nicht das Leserecht.
             */
            [
                ids.SAMMLUNG.scan,
                'Leafs durchsuchen (laeuft bis fertig)',
                'Scan leaves (until done)',
                'boolean',
                'switch',
                '',
                true,
            ],
            [ids.SAMMLUNG.scanState, 'Wie weit ist die Suche?', 'Scan progress', 'string', 'text', '', false],
            [
                ids.SAMMLUNG.trendJson,
                'Werteverlauf der gefundenen Leafs (JSON)',
                'Value history of found leaves (JSON)',
                'string',
                'json',
                '',
                false,
            ],
            [ids.SAMMLUNG.trendSize, 'Umfang des Verlaufs', 'History size', 'string', 'text', '', false],
            // Die Feinaufzeichnung - siehe leafVerlaufFeinRunde. Eintragen, was genau
            // beobachtet werden soll ("2/6192"); leer schaltet sie ab.
            [
                ids.SAMMLUNG.trendLeaf,
                'Ein Leaf engmaschig mitschreiben (z. B. 2/6192)',
                'Record one leaf closely (e.g. 2/6192)',
                'string',
                'text',
                '',
                true,
            ],
            [
                ids.SAMMLUNG.scanJson,
                'Gefundene Leafs mit Feldern (JSON)',
                'Found leaves with fields (JSON)',
                'string',
                'json',
                '',
                false,
            ],
            // Dasselbe ohne Seriennummer, MAC, IP und WLAN-Name - zum Teilen.
            [
                ids.SAMMLUNG.scanJsonAnonym,
                'Gefundene Leafs ohne Kennungen (JSON, zum Teilen)',
                'Found leaves without identifiers (JSON, for sharing)',
                'string',
                'json',
                '',
                false,
            ],
            // Rohwert von /State.ExtendedState - nur Diagnose, siehe extendedStateDiagnose.
            [
                ids.SAMMLUNG.extendedState,
                'ExtendedState aus /State (Hex, Diagnose)',
                'ExtendedState from /State (hex, diagnostics)',
                'string',
                'text',
                '',
                false,
            ],
            /*
             * Rolle "level", nicht value.*: Beide Felder sind EINGABEN des Nutzers und damit
             * beschreibbar. value.* verlangt write = false - die Objektpruefung des PR #6471
             * meldete das am 11.09.2026 als E1011, und "value.volume" gibt es im Rollenkatalog
             * gar nicht (E1008, am 24.08.2026 schon einmal an anderer Stelle entfernt).
             */
            [
                ids.SAMMLUNG.inputEnergy,
                'Energie aus der Miele-App (kWh)',
                'Energy from the Miele app (kWh)',
                'number',
                'level',
                'kWh',
                true,
            ],
            [
                ids.SAMMLUNG.inputWater,
                'Wasser aus der Miele-App (l)',
                'Water from the Miele app (l)',
                'number',
                'level',
                'l',
                true,
            ],
        ];
        for (const [k, nameDe, nameEn, typ, rolle, einheit, schreibbar] of felder) {
            // extendObject, nicht setObjectNotExists: Sonst erreicht eine korrigierte Rolle oder ein
            // uebersetzter Name nie eine Installation, auf der der Datenpunkt schon existiert.
            const common = {
                name: namen.text(nameDe, nameEn, de),
                type: typ,
                role: rolle,
                unit: einheit || undefined,
                read: true,
                write: schreibbar,
            };
            // Erklaerung im Objektbrowser. Ohne sie ist "Was noch fehlt" nicht zu deuten,
            // und bei leafVerlaufFein weiss niemand, was er eintragen soll.
            const desc = namen.beschreibung(`${ids.KANAL.collection}.${k}`, de);
            if (desc) {
                common.desc = desc;
            }
            await this.extendObjectAsync(`${ids.kanal(deviceId)}.${k}`, {
                type: 'state',
                common,
                native: {},
            });
        }
        // Die beiden Eingabefelder beobachten - sie sind der einzige Weg fuer alle, die keine
        // Cloud angebunden haben.
        this.subscribeStates(ids.s(deviceId, 'inputEnergy'));
        this.subscribeStates(ids.s(deviceId, 'inputWater'));
        // Ohne dieses Abonnement bleibt der Schalter wirkungslos: Er laesst sich druecken,
        // der Adapter erfaehrt es nur nie.
        this.subscribeStates(ids.s(deviceId, 'scan'));
        // Ohne dieses Abonnement bliebe die Feinaufzeichnung ein Feld, das niemand liest.
        this.subscribeStates(ids.s(deviceId, 'trendLeaf'));
        this._sammlungCreated[deviceId] = true;
    }

    /**
     * Handeingaben aus der Miele-App in den zuletzt gesammelten Datensatz uebernehmen.
     *
     * Aufgerufen aus onStateChange. Beide Felder koennen einzeln kommen - wer nur den
     * Wasserwert kennt, traegt eben nur den ein.
     *
     * @param deviceId Geraete-ID
     * @param feld Name des Eingabefeldes
     * @param wert eingegebener Wert
     */
    async sammlungHandeingabe(deviceId, feld, wert) {
        const s = await this.getStateAsync(ids.s(deviceId, 'records'));
        let liste = [];
        try {
            liste = JSON.parse(s && s.val) || [];
        } catch {
            return;
        }
        if (!liste.length) {
            this.log.warn(`${deviceId}: manual input without a record - wait for a program first`);
            return;
        }
        const werte = feld === ids.SAMMLUNG.inputEnergy ? { energyKwh: wert } : { waterL: wert };
        const neu = sammler.manuellNachtragen(liste, werte);
        await this.setStateAsync(ids.s(deviceId, 'records'), { val: JSON.stringify(neu), ack: true });
        await this.setStateAsync(ids.s(deviceId, 'progress'), { val: sammler.fortschritt(neu), ack: true });
        this.log.info(`${deviceId}: manual input accepted (${feld} = ${wert})`);
    }

    async ensureEcoObjects(deviceId) {
        if (!this._ecoCreated) {
            this._ecoCreated = {};
        }
        // Die Namen haengen an der Quelle der Energie (siehe ecoCommon): Wechselt sie, neu anlegen.
        const dev = this.devices && this.devices[deviceId];
        const amtlich = !!(dev && dev.ecoAmtlichEnergie);
        const variante = amtlich ? 'amtlich' : 'vorgabe';
        if (this._ecoCreated[deviceId] === variante) {
            return;
        }
        const german = this.config.germanNames !== false;
        await this.extendObjectAsync(`${deviceId}.eco`, {
            type: 'channel',
            common: objdef.ecoCommon(german)['eco'],
            native: {},
        });
        // Dieselbe Quelle wie aktualisiereEcoNamen - siehe lib/objects.js, ecoStates.
        // Zwei getrennte Tabellen fuer dieselben Punkte waren bis 0.3.10 der Grund dafuer,
        // dass die Umbenennung der Energiefelder wirkungslos blieb: Diese Stelle setzte
        // beim naechsten laufenden Programm die alten Namen zurueck.
        const defs = objdef.ecoStates(german, this.config.ecoRawFields, amtlich);
        for (const d of defs) {
            await this.extendObjectAsync(`${deviceId}.eco.${d.sub}`, {
                type: 'state',
                common: d.common,
                native: {},
            });
        }
        this._ecoCreated[deviceId] = variante;
    }

    /** Sekundengenaue Rest-/Laufzeit aus DOP2 2/256 (#7 Rest s, #8 Lauf s) – nur wo verfügbar. */
    /**
     * Betriebsstunden lesen - selten, weil sie sich selten aendern.
     *
     * Einmal beim Start und danach stuendlich: Ein Zaehler, der pro Programm um ein paar
     * Stunden steigt, braucht keine engere Abfrage. Jede gesparte Anfrage kommt dem Geraet
     * zugute, das nur eine Verbindung gleichzeitig bedienen kann.
     */
    async pollHours() {
        for (const [deviceId, dev] of Object.entries(this.devices)) {
            if (this._hoursUnbekannt && this._hoursUnbekannt[deviceId]) {
                continue;
            }
            let fields;
            try {
                const res = await dev.api.readDop2(dev.route, HOURS_LEAF.unit, HOURS_LEAF.attr);
                if (res.status !== 200 || !res.headers['x-signature']) {
                    // Kennt das Geraet den Leaf nicht, wird er nicht wieder gefragt - anders als
                    // beim Eco-Leaf gibt es hier keinen Grund, es spaeter noch einmal zu
                    // versuchen: Ein Zaehler taucht nicht mit dem naechsten Programm auf.
                    if (MieleLocal.kenntLeafNicht(res.status)) {
                        if (!this._hoursUnbekannt) {
                            this._hoursUnbekannt = {};
                        }
                        this._hoursUnbekannt[deviceId] = true;
                        this.log.debug(
                            `Operating hours ${deviceId}: leaf 2/119 unknown ` +
                                `(HTTP ${res.status}), no longer queried`,
                        );
                    }
                    continue;
                }
                ({ fields } = dop2.parseLeaf(this.mc.decryptResponse(res.headers['x-signature'], res.body)));
            } catch (e) {
                this.log.debug(`Operating hours ${deviceId}: ${e.message}`);
                continue;
            }
            await this.geraeteWerteSchreiben(deviceId, `${HOURS_LEAF.unit}/${HOURS_LEAF.attr}`, fields);
            const f = fields[HOURS_IDX];
            /*
             * DER ROHWERT STEHT IN MINUTEN, nicht in Stunden.
             *
             * Bis zum 11.09.2026 wurde er unveraendert als Stunden gespeichert. Die Spuelmaschine
             * meldete damit 439713 "Betriebsstunden" - 50 Jahre Dauerbetrieb. In Minuten sind es
             * 7329 Stunden, und das passt zu einem Geraet, das taeglich laeuft. ha-miele-at-lan
             * kommt unabhaengig zum selben Schluss (Leaf 2/119, alle fuenf Werte in Minuten).
             */
            const roh = f && typeof f.value === 'number' ? f.value : null;
            const stunden = felder.stundenAusLeaf(roh);
            // Null nicht uebernehmen: Ein Zaehler, der bei 0 steht, ist bei einem Geraet in
            // Betrieb kein Messwert, sondern ein Zeichen, dass dieses Modell ihn nicht fuehrt.
            if (stunden === null || stunden <= 0) {
                continue;
            }
            await this.extendObjectAsync(`${deviceId}.info.operatingHours`, {
                type: 'state',
                common: {
                    name: namen.text(
                        'Betriebsstunden gesamt',
                        'Total operating hours',
                        this.config.germanNames !== false,
                    ),
                    role: 'value.interval',
                    type: 'number',
                    unit: 'h',
                    read: true,
                    write: false,
                    def: 0,
                },
                native: {},
            });
            await this.setStateAsync(`${deviceId}.info.operatingHours`, { val: stunden, ack: true });
            this.log.debug(`Operating hours ${deviceId}: ${roh} min = ${stunden} h`);
        }
    }

    async pollSeconds() {
        for (const [deviceId, dev] of Object.entries(this.devices)) {
            // Läuft kein Programm (Status ≠ In Betrieb/Pause), die Sekundenwerte auf 0 zurücksetzen -
            // sonst blieben nach Programmende die letzten Rest-/Laufzeiten stehen (z. B. 5100 s
            // „Restzeit" bei fertiger Maschine). Spart zugleich den DOP2-Call im Ruhezustand.
            const st = await this.getStateAsync(`${deviceId}.state.status`);
            const running = st && (st.val === 5 || st.val === 6);
            if (!running) {
                await this.ensureSecondsObjects(deviceId);
                await this.setStateAsync(`${deviceId}.state.remainingSeconds`, { val: 0, ack: true });
                await this.setStateAsync(`${deviceId}.state.elapsedSeconds`, { val: 0, ack: true });
                continue;
            }
            let fields;
            try {
                const res = await dev.api.readDop2(dev.route, SEC_LEAF.unit, SEC_LEAF.attr);
                // Einmal je Wechsel ins Debug-Log: ob das Geraet Rest-/Laufzeit auch ueber DOP2
                // liefert, ist bei Restzeit-Problemen die naechste Frage (Feldbericht 30.11.2026).
                const secStatus = res.status === 200 && res.headers['x-signature'] ? 200 : res.status;
                if (dev.secStatusGemeldet !== secStatus) {
                    dev.secStatusGemeldet = secStatus;
                    this.log.debug(
                        `Seconds ${this.kennung(deviceId)}: ${SEC_LEAF.unit}/${SEC_LEAF.attr} HTTP ${secStatus}`,
                    );
                }
                if (secStatus !== 200) {
                    continue;
                }
                ({ fields } = dop2.parseLeaf(this.mc.decryptResponse(res.headers['x-signature'], res.body)));
            } catch {
                continue; // Gerät ohne 2/256 oder gerade beschäftigt
            }
            await this.geraeteWerteSchreiben(deviceId, `${SEC_LEAF.unit}/${SEC_LEAF.attr}`, fields);
            const rem =
                fields[SEC_REMAINING_IDX] && typeof fields[SEC_REMAINING_IDX].value === 'number'
                    ? fields[SEC_REMAINING_IDX].value
                    : null;
            const ela =
                fields[SEC_ELAPSED_IDX] && typeof fields[SEC_ELAPSED_IDX].value === 'number'
                    ? fields[SEC_ELAPSED_IDX].value
                    : null;
            if (rem == null && ela == null) {
                continue;
            }
            await this.ensureSecondsObjects(deviceId);
            // Nur echte Werte uebernehmen. Bei laufendem Programm liefert nicht jedes Geraet die
            // Sekunden: die Waschmaschine (WCR860) meldet in 2/256 durchgaengig 0, waehrend
            // /State parallel 11 Minuten Restzeit ausweist - die Spuelmaschine liefert dort
            // korrekte Werte. Eine 0 als "Rest" zu schreiben laesst die Anzeige auf 0:00:00
            // stehen, obwohl das Programm laeuft. Auf 0 zurueckgesetzt wird oben, wenn das
            // Programm wirklich endet.
            if (rem) {
                await this.setStateAsync(`${deviceId}.state.remainingSeconds`, { val: rem, ack: true });
            }
            if (ela) {
                await this.setStateAsync(`${deviceId}.state.elapsedSeconds`, { val: ela, ack: true });
            }
        }
    }

    async ensureSecondsObjects(deviceId) {
        if (!this._secCreated) {
            this._secCreated = {};
        }
        if (this._secCreated[deviceId]) {
            return;
        }
        const german = this.config.germanNames !== false;
        await this.extendObjectAsync(`${deviceId}.state.remainingSeconds`, {
            type: 'state',
            common: {
                name: namen.text('Restzeit (Sekunden)', 'Remaining time (seconds)', german),
                role: 'value.interval',
                type: 'number',
                unit: 's',
                def: 0,
                read: true,
                write: false,
            },
            native: {},
        });
        await this.extendObjectAsync(`${deviceId}.state.elapsedSeconds`, {
            type: 'state',
            common: {
                name: namen.text('Laufzeit (Sekunden)', 'Elapsed time (seconds)', german),
                role: 'value.interval',
                type: 'number',
                unit: 's',
                def: 0,
                read: true,
                write: false,
            },
            native: {},
        });
        this._secCreated[deviceId] = true;
    }

    /** SuperVision-Enrollment für alle Geräte (Push aktivieren). */
    async enrollAll() {
        if (!this.push) {
            return;
        }
        for (const [deviceId, dev] of Object.entries(this.devices)) {
            try {
                const r = await enroll.enrollDevice(dev.api, {
                    route: dev.route,
                    ourFab: this.push.ourFab,
                    hostIp: this.push.hostIp,
                    port: this.config.pushPort || 18082,
                    log: this.log,
                });
                this.log.info(
                    `Enrollment ${deviceId}: SuperVision=${r.supervisionOk}, Subscriptions=[${r.subscriptions.join(' ')}]`,
                );
            } catch (e) {
                this.log.warn(`Enrollment for ${deviceId} failed: ${e.message}`);
            }
        }
    }

    /**
     * Wie lange nach einem gescheiterten Statusabruf gewartet wird, bevor es der zweite Versuch
     * probiert. Kurz genug, um vor dem naechsten regulaeren Durchlauf fertig zu sein.
     */
    static get RETRY_PAUSE_MS() {
        return 1500;
    }

    /**
     * Alle Geraete abfragen - oder nur die, deren Termin gekommen ist (siehe abstandFuer()).
     *
     * @param nurFaellige true: Geraete mit spaeterem Termin auslassen
     */
    async pollAll(nurFaellige = false) {
        let ok = false;
        const jetzt = Date.now();
        for (const [deviceId, dev] of Object.entries(this.devices)) {
            if (nurFaellige && !takt.istFaellig(dev, jetzt)) {
                // Nicht dran - fuer info.connection zaehlt sein letzter Stand.
                ok = ok || dev.erreichbar === true;
                continue;
            }
            // Zweiter Anlauf, bevor ein Abruf als Fehler gilt. Das XKM-Modul der Geraete legt im
            // laufenden Betrieb sporadisch auf ("read ECONNRESET") oder antwortet kurz mit 404 -
            // am 23.08.2026 an der laufenden Waschmaschine mit 21 % der Abrufe gemessen, waehrend
            // die beiden anderen Geraete bei 0 % standen. Beim ersten Fehlversuch sofort
            // info.connected fallen zu lassen liess die Verbindung im Minutentakt flackern,
            // obwohl das Geraet die ganze Zeit erreichbar war.
            let fehler = null;
            let wiederholt = false;
            for (let versuch = 1; versuch <= 2; versuch++) {
                try {
                    const state = await dev.api.getState(dev.route);
                    if (state) {
                        this.stateRohMelden(deviceId, dev, state);
                        await this.applyState(deviceId, state);
                        await this.extendedStateDiagnose(deviceId, state).catch(e =>
                            this.log.debug(`State ${this.kennung(deviceId)}: ExtendedState - ${e.message}`),
                        );
                        await this.setStateAsync(`${deviceId}.info.connected`, { val: true, ack: true });
                        ok = true;
                    }
                    fehler = null;
                    break;
                } catch (e) {
                    fehler = e;
                    if (versuch === 1) {
                        this.log.debug(`Polling ${deviceId} failed: ${e.message} - second attempt`);
                        wiederholt = true;
                        await new Promise(r => this.setTimeout(r, MieleLocal.RETRY_PAUSE_MS));
                    } else {
                        this.log.debug(`Polling ${deviceId} failed twice: ${e.message}`);
                    }
                }
            }
            if (fehler) {
                await this.setStateAsync(`${deviceId}.info.connected`, { val: false, ack: true });
                // Nicht erreichbar: keine Knoepfe auf der Karte, bis das Geraet wieder antwortet.
                await this.angebotAktualisieren(deviceId, false).catch(() => {});
            }
            /*
             * Den Wechsel einmal melden, nicht jeden Fehlversuch.
             *
             * Bis 0.3.46 stand ein Ausfall nur im debug-Log - auf Stufe info sah man nichts,
             * waehrend die Waschmaschine am 16.10.2026 nach einem WLAN-Ausfall stundenlang
             * verschwunden blieb. Jede Abfrage einzeln auf info zu heben waere das Gegenteil:
             * alle zwei Minuten dieselbe Zeile. Also: eine Zeile beim Wegfall, eine bei der
             * Rueckkehr, dazwischen nur debug.
             */
            if (fehler && dev.erreichbar !== false) {
                this.log.info(
                    `${deviceId} (${dev.ip}) not reachable: ${fehler.message} - ` +
                        `still trying every ${Math.round(this.abstandFuer(dev) / 1000)} s`,
                );
                dev.wegSeit = Date.now();
            } else if (!fehler && dev.erreichbar === false) {
                const min = dev.wegSeit ? Math.round((Date.now() - dev.wegSeit) / 60000) : null;
                this.log.info(`${deviceId} (${dev.ip}) reachable again${min !== null ? ` after ${min} min` : ''}`);
                dev.wegSeit = null;
            }
            dev.erreichbar = !fehler;
            // Erst nach applyState: dev.active ist dann auf dem Stand dieser Abfrage.
            dev.naechsteAbfrage = Date.now() + this.abstandFuer(dev);
            await this.verbucheAbfrage(deviceId, fehler, wiederholt && !fehler);
        }
        await this.setStateAsync('info.connection', { val: ok, ack: true });
    }

    /**
     * Rohes /State ins Debug-Log, sobald es sich aendert - nur Diagnose.
     *
     * Feldbericht 30.11.2026 (Trockner TE100CWP): Restzeit und Fortschritt blieben nach dem
     * Programmstart stehen, waehrend der Zeitstempel bei jeder Abfrage neu gesetzt wurde. Ob das
     * Geraet dabei wirklich immer dieselben Werte meldet, liess sich aus dem Log nicht ablesen -
     * es stand nur das Ergebnis in den Datenpunkten. Diese Zeile zeigt die Antwort selbst. Eine
     * Zeile je Aenderung, im Programm also etwa eine je Minute; ohne ExtendedState (siehe
     * extendedStateDiagnose) und ohne Kennungen.
     *
     * @param {string} deviceId Geraete-ID
     * @param {object} dev Geraeteeintrag
     * @param {object} state Antwort von /State
     */
    stateRohMelden(deviceId, dev, state) {
        if (!dev) {
            return;
        }
        const text = objdef.stateDiagnose(state);
        if (!text || dev.stateRohLetzter === text) {
            return;
        }
        dev.stateRohLetzter = text;
        this.log.debug(`State ${this.kennung(deviceId)}: /State ${text}`);
    }

    /**
     * /State.ExtendedState mitlesen - NUR als Diagnose, ohne Deutung.
     *
     * WAS MAN DARUEBER WEISS. Das Feld ist ein Hex-Text, dessen Aufbau je Geraeteart verschieden
     * ist. Fuer Kochfelder ist er belegt (ha-miele-at-lan, extended_state.py: Kochzonen,
     * Leistungsstufen). Fuer Waschmaschinen gibt es nur den Hinweis, dass bei WMV960/G6992 die
     * Bytes 50-51 Energie in 0,1 kWh und 52-53 Wasser in Litern tragen sollen - ungeprueft und
     * modellabhaengig. Deshalb: Rohwert in einen Diagnosepunkt (wenn der Sammlungskanal existiert)
     * und eine Debug-Zeile, sobald sich etwas aendert. Als Verbrauch gedeutet wird nichts.
     *
     * @param {string} deviceId Geraete-ID
     * @param {object} state Antwort von /State
     */
    async extendedStateDiagnose(deviceId, state) {
        const dev = this.devices && this.devices[deviceId];
        const hex = state && state.ExtendedState;
        if (!dev || typeof hex !== 'string' || !hex) {
            if (dev && !dev.extStateGemeldet) {
                dev.extStateGemeldet = true;
                this.log.debug(`State ${this.kennung(deviceId)}: no ExtendedState in /State`);
            }
            return;
        }
        if (dev.extStateLetzter === hex) {
            return;
        }
        dev.extStateLetzter = hex;
        dev.extStateGemeldet = true;
        const b = /^[0-9a-f]+$/i.test(hex) && hex.length % 2 === 0 ? Buffer.from(hex, 'hex') : null;
        let bytes = '';
        if (b && b.length >= 54) {
            bytes =
                `, bytes 50-53 ${b.subarray(50, 54).toString('hex')} ` +
                `(u16 BE ${b.readUInt16BE(50)}/${b.readUInt16BE(52)}, LE ${b.readUInt16LE(50)}/${b.readUInt16LE(52)})`;
        }
        this.log.debug(
            `State ${this.kennung(deviceId)}: ExtendedState ${b ? `${b.length} bytes` : `${hex.length} chars`}` +
                `${bytes}: ${hex.slice(0, 160)}${hex.length > 160 ? '…' : ''}`,
        );
        if (this._sammlungCreated && this._sammlungCreated[deviceId]) {
            await this.setStateChangedAsync(ids.s(deviceId, 'extendedState'), { val: hex.slice(0, 4000), ack: true });
        }
    }

    /**
     * Die Kontrollfrage: Gibt das Modul gerade Auskunft?
     *
     * WARUM NICHT AM STATUS. Der Status sagt nichts darueber, ob das Modul Kapazitaet hat; ein
     * ausgeschaltetes Geraet kann ein waches Modul haben und umgekehrt. Gefragt wird deshalb eine
     * Adresse, deren Antwort bekannt ist: Ein gespraechsbereites Modul antwortet mit Daten oder
     * 404 - "kenne ich nicht" ist eine Auskunft. Ein schlafendes oder ausgelastetes Modul
     * antwortet auf ALLES mit 500.
     *
     * @param deviceId Geraete-ID
     * @returns {Promise<'wach'|'schlaeft'|'stoerung'|'unbekannt'>} 'unbekannt' heisst: Das Geraet
     *          hat die Kontrolladresse nie beantwortet, es wird trotzdem versucht (siehe
     *          leafscan.trotzdemVersuchen).
     */
    async kontrollfrage(deviceId) {
        const dev = this.devices && this.devices[deviceId];
        if (!dev) {
            return 'stoerung';
        }
        this._kontrollTaub = this._kontrollTaub || {};
        this._kontrollKennt = this._kontrollKennt || {};
        const [unit, attr] = KONTROLL_ADRESSE;
        try {
            const res = await dev.api.readDop2(dev.route, unit, attr, 0, 0, leafscan.SCAN_TIMEOUT_LANGSAM_MS);
            if (res.status === 503) {
                return 'schlaeft';
            }
            if (res.status !== 500) {
                this._kontrollKennt[deviceId] = true;
                this._kontrollTaub[deviceId] = 0;
                return 'wach';
            }
        } catch (e) {
            this.log.debug(`${deviceId}: control request ${unit}/${attr} - ${e.message}`);
            return 'stoerung';
        }
        if (this._kontrollKennt[deviceId]) {
            return 'schlaeft';
        }
        this._kontrollTaub[deviceId] = (this._kontrollTaub[deviceId] || 0) + 1;
        if (
            !leafscan.trotzdemVersuchen({
                kennt: false,
                taub: this._kontrollTaub[deviceId],
                grenze: KONTROLLE_TAUB_MAX,
            })
        ) {
            return 'schlaeft';
        }
        if (this._kontrollTaub[deviceId] === KONTROLLE_TAUB_MAX) {
            this.log.info(
                `${deviceId}: control address ${unit}/${attr} did not answer ${KONTROLLE_TAUB_MAX} times ` +
                    '- this model apparently does not know the range. The scan is tried anyway; ' +
                    'a 500 then only counts once the module has proven it is awake.',
            );
        }
        return 'unbekannt';
    }

    /**
     * Den langsamen Leaf-Scan anwerfen - je Geraet mit gesetztem Schalter eine eigene Schleife,
     * falls fuer dieses Geraet noch keine laeuft. Siehe lib/scanplaner.js.
     *
     * JE GERAET EIN EIGENER TAKT (seit 13.11.2026 abends): hoechstens eine Anfrage je
     * leafscan.TAKT_MS und Geraet, nie zwei gleichzeitig an dasselbe Geraet. Verschiedene Geraete
     * laufen unabhaengig und parallel - ein haengender Backofen haelt Wasch- und Spuelmaschine nicht
     * mehr auf. Eine Schleife endet von selbst, sobald ihr Schalter faellt.
     */
    scanPlanerStarten() {
        if (this.stopping) {
            return;
        }
        this._scan = this._scan || {};
        if (!this._scanPlaner) {
            this._scanPlaner = new ScanPlaner({
                geraete: () => Object.keys(this.devices || {}),
                aktiv: async deviceId => {
                    const st = await this.getStateAsync(ids.s(deviceId, 'scan'));
                    return !!(st && st.val === true);
                },
                schritt: deviceId => this.scanSchritt(deviceId),
                beendet: async deviceId => {
                    if (this._scan[deviceId]) {
                        // Abgeschaltet: Ungesichertes sichern und den Zwischenstand vergessen -
                        // beim naechsten Einschalten wird frisch aus dem Datenpunkt gelesen.
                        await this.scanSichern(deviceId, true);
                        delete this._scan[deviceId];
                        this.log.info(`${deviceId}: leaf scan stopped.`);
                    }
                },
                warten: ms => new Promise(r => this.setTimeout(r, ms)),
                stopp: () => !!this.stopping,
                log: this.log,
                taktMs: leafscan.TAKT_MS,
            });
        }
        this._scanPlaner.starten().catch(e => this.log.warn(`Leaf scan could not be started - ${e.message}`));
    }

    /**
     * Den Scan-Zwischenstand eines Geraets sichern (scanJson, scanJsonAnonym, scanState).
     *
     * @param {string} deviceId Geraete-ID
     * @param {boolean} [nurWennNoetig] nur schreiben, wenn seit dem letzten Mal etwas dazukam
     */
    async scanSichern(deviceId, nurWennNoetig = false) {
        const z = this._scan && this._scan[deviceId];
        if (!z || !z.bisher || (nurWennNoetig && !z.ungespeichert)) {
            return;
        }
        await this.scanErgebnisSchreiben(deviceId, z.bisher);
        z.ungespeichert = 0;
        await this.scanStandMelden(deviceId);
    }

    /**
     * collection.scanState schreiben: Fortschritt und, wenn der Scan gerade wartet, warum.
     *
     * @param {string} deviceId Geraete-ID
     */
    async scanStandMelden(deviceId) {
        const z = this._scan && this._scan[deviceId];
        if (!z || !z.bisher) {
            return;
        }
        let text = leafscan.fortschritt(z.bisher).text;
        if (z.warum) {
            text += ` - ${z.warum}`;
        }
        await this.setStateChangedAsync(ids.s(deviceId, 'scanState'), { val: text, ack: true });
    }

    /**
     * Ein Schritt des langsamen Scans fuer ein Geraet: hoechstens EINE Anfrage.
     *
     * @param {string} deviceId Geraete-ID
     * @returns {Promise<'gefragt'|'warten'|'ausweichen'|number>} 'gefragt', wenn eine Anfrage an das
     *          Geraet ging; 'ausweichen', wenn die normale Abfrage gerade dran ist; eine Zahl nennt
     *          die Wartezeit in ms bis zum naechsten sinnvollen Versuch
     */
    async scanSchritt(deviceId) {
        const dev = this.devices && this.devices[deviceId];
        if (!dev) {
            return 'warten';
        }
        const jetzt = Date.now();
        let z = this._scan[deviceId];
        if (!z) {
            await this.ensureSammlungObjects(deviceId, true);
            let bisher = {};
            try {
                const s = await this.getStateAsync(ids.s(deviceId, 'scanJson'));
                bisher = JSON.parse((s && s.val) || '{}') || {};
            } catch {
                bisher = {};
            }
            z = this._scan[deviceId] = { bisher, pauseBis: 0, fehler: 0, wachBis: 0, ungespeichert: 0, warum: '' };
            this.log.info(`${deviceId}: leaf scan running - ${leafscan.fortschritt(bisher).text}`);
        }
        const warten = async warum => {
            if (z.warum !== warum) {
                z.warum = warum;
                // Auch ins Debug-Log: Feldbericht 30.11.2026 - der Scan wartete im Programm auf
                // 10 min ohne Statuswechsel, im Log stand dazu nichts.
                this.log.debug(`${deviceId}: leaf scan ${warum}`);
                await this.scanSichern(deviceId);
            }
            return 'warten';
        };
        const uhr = t => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
        if (z.pauseBis > jetzt) {
            return z.pauseBis - jetzt;
        }

        /*
         * Kein Programm, Status seit einer Weile ruhig, normale Abfrage erreicht das Geraet.
         * Waehrend einer Feinaufzeichnung bleibt das Modul ebenfalls in Ruhe.
         */
        const status = await this.getStateAsync(`${deviceId}.state.status`);
        // Statuswechsel (z. B. Geraet wird wach): einen frueheren Kontroll-Verzicht aufheben, damit
        // die Wach-Frage neu gestellt wird und der Scan nicht endlos ohne Zaehlung dreht (Issue #25).
        if (leafscan.kontrolleBeiStatuswechsel(z, status && status.val)) {
            this.log.debug(`${deviceId}: leaf scan - status changed, re-checking wake state`);
        }
        const erlaubt = leafscan.scanErlaubt({
            status: status && status.val,
            seitMs: status ? jetzt - (status.lc || status.ts || jetzt) : 0,
            verbunden: dev.erreichbar !== false,
        });
        if (!erlaubt || (this.feinTimer && this.feinTimer[deviceId])) {
            z.wachBis = 0;
            return warten(`waiting: appliance busy (status ${status && status.val}) or not reachable`);
        }
        // Im Programm gebremst: je Geraet hoechstens eine Anfrage pro BETRIEB_ABSTAND_MS.
        // Ebenso eine Stunde lang nach einer Stoerung (Schonphase): Der Backofen H2469BP lief am
        // 13.11.2026 bei 25 s Takt nach rund zehn Adressen in Timeouts, waehrend /State weiter
        // antwortete.
        const gebremst = erlaubt === 'betrieb' || (z.schonBis && z.schonBis > jetzt);
        if (gebremst && z.letzteAnfrage && jetzt - z.letzteAnfrage < leafscan.BETRIEB_ABSTAND_MS) {
            return z.letzteAnfrage + leafscan.BETRIEB_ABSTAND_MS - jetzt;
        }
        /*
         * Der normalen Abfrage ausweichen: Laeuft gerade eine Anfrage an dieses Geraet oder steht
         * eine an (/State, EcoFeedback, Steuerbefehl), wartet der Scan ein paar Sekunden. Die
         * Warteschlange in lib/api.js wuerde ihn ohnehin hinten anstellen - so drueckt er aber
         * nicht direkt hinter der normalen Abfrage nach.
         */
        if (dev.api && dev.api.offen > 0) {
            return 'ausweichen';
        }
        z.letzteAnfrage = jetzt;

        // Ist das Modul wach? Ein Beleg gilt WACH_GUELTIG_MS; danach erst die Kontrollfrage.
        if (z.wachBis <= jetzt && !z.ohneKontrolle) {
            const k = await this.kontrollfrage(deviceId);
            if (k === 'wach') {
                z.wachBis = Date.now() + leafscan.WACH_GUELTIG_MS;
                if (leafscan.fehlerVerzeihen(z.schonBis, Date.now())) {
                    z.fehler = 0;
                }
                if (z.warum) {
                    z.warum = '';
                    await this.scanStandMelden(deviceId);
                }
            } else if (k === 'unbekannt') {
                z.ohneKontrolle = true;
            } else if (k === 'schlaeft') {
                z.pauseBis = Date.now() + leafscan.RUHE_MS;
                this.log.debug(
                    `${deviceId}: leaf scan - module not talking (control 500/503), next try ${uhr(z.pauseBis)}`,
                );
                await warten(`waiting: module asleep, next try ${uhr(z.pauseBis)}`);
            } else {
                this.scanRueckzug(deviceId, z, 'control request failed');
                await warten(`paused until ${uhr(z.pauseBis)} after ${z.fehler} connection error(s)`);
            }
            return 'gefragt';
        }

        const adr = leafscan.naechsteAdresse(z.bisher, jetzt);
        if (!adr) {
            const f = leafscan.fortschritt(z.bisher);
            if (!f.offen) {
                z.warum = '';
                await this.scanSichern(deviceId);
                this.log.info(`${deviceId}: leaf scan finished - ${f.text}`);
                // Kein einziges Leaf hat geantwortet: das Modul spricht kein DOP2 (localControl "no").
                await this.localControlSetzen(deviceId);
                await this.setStateAsync(ids.s(deviceId, 'scan'), { val: false, ack: true });
                delete this._scan[deviceId];
                return 'warten';
            }
            z.pauseBis = jetzt + 15 * 60000;
            return warten(`waiting: remaining addresses are due for confirmation later`);
        }

        const { unit, attr } = adr;
        // Im Programm zaehlt ein 500 nie - das Modul ist dann oft nur ausgelastet.
        const wach = z.wachBis > jetzt && erlaubt === 'ruhe';
        let ergebnis;
        try {
            const res = await dev.api.readDop2(dev.route, unit, attr, 0, 0, leafscan.SCAN_TIMEOUT_LANGSAM_MS);
            if (res.status === 200 && res.headers['x-signature']) {
                /*
                 * Eine Antwort, die sich nicht dekodieren laesst, ist trotzdem eine Antwort -
                 * Status 200, Fehlertext daneben, Rohdaten zur spaeteren Auswertung. Ein leeres
                 * Leaf ebenso: Die Adresse gibt es.
                 */
                try {
                    const felderGelesen = this.leafFelder(res);
                    ergebnis =
                        felderGelesen && Object.keys(felderGelesen).length
                            ? { felder: felderGelesen }
                            : { status: 200, fehler: 'empty leaf', roh: this.leafRoh(res) };
                } catch (e) {
                    ergebnis = { status: 200, fehler: e.message, roh: this.leafRoh(res) };
                    this.log.debug(`${this.kennung(deviceId)}: ${unit}/${attr} answers, but ${e.message}`);
                }
            } else {
                ergebnis = { status: res.status };
            }
        } catch (e) {
            ergebnis = { status: `Fehler: ${e.message}`.slice(0, 60) };
        }

        if (leafscan.beschaeftigt(ergebnis) && wach) {
            // Wach und in Ruhe, und trotzdem 503: liegt an der Adresse - vermerken, weiterziehen.
            z.bisher = leafscan.einordnen(z.bisher, unit, attr, ergebnis, {
                wach,
                jetzt: Date.now(),
                besetztJeAdresse: true,
            });
            z.ungespeichert++;
            this.log.debug(`${deviceId}: leaf scan - ${unit}/${attr} busy (503) although awake, retried later`);
            return 'gefragt';
        }
        if (leafscan.beschaeftigt(ergebnis)) {
            // "Gerade nicht" - keine Auskunft ueber die Adresse, nur ueber das Modul.
            z.wachBis = 0;
            z.pauseBis = Date.now() + leafscan.RUHE_MS;
            this.log.debug(`${deviceId}: leaf scan - ${unit}/${attr} busy (503), next try ${uhr(z.pauseBis)}`);
            await warten(`waiting: module busy, next try ${uhr(z.pauseBis)}`);
            return 'gefragt';
        }

        const vorher = z.bisher[leafscan.schluessel(unit, attr)];
        z.bisher = leafscan.einordnen(z.bisher, unit, attr, ergebnis, { wach, jetzt: Date.now() });
        z.ungespeichert++;

        if (leafscan.ueberlastet(ergebnis)) {
            this.scanRueckzug(deviceId, z, `${unit}/${attr}: ${String(ergebnis.status).replace(/^Fehler: /, '')}`);
            await warten(`paused until ${uhr(z.pauseBis)} after ${z.fehler} connection error(s)`);
            return 'gefragt';
        }
        if (leafscan.fehlerVerzeihen(z.schonBis, Date.now())) {
            z.fehler = 0;
        }

        const neu = z.bisher[leafscan.schluessel(unit, attr)];
        const st = Number(ergebnis.status);
        if (neu.antwortet || st === 404 || st === 101) {
            // Das Modul unterscheidet - es ist wach.
            z.wachBis = Date.now() + leafscan.WACH_GUELTIG_MS;
        }
        if (neu.antwortet) {
            const umfang = neu.anzahl ? ` with ${neu.anzahl} fields` : ` (${neu.fehler})`;
            const frueher = vorher && !vorher.antwortet ? ` (before: ${vorher.status})` : '';
            this.log.info(`${deviceId}: leaf scan - ${unit}/${attr} answers${umfang}${frueher}`);
            await this.scanSichern(deviceId);
        } else {
            this.log.debug(
                `${deviceId}: leaf scan - ${unit}/${attr} status ${neu.status}, ` +
                    `confirmed ${leafscan.bestaetigungen(neu)}x${wach || neu.status !== 500 ? '' : ' (500 not counted)'}`,
            );
            if (z.ungespeichert >= 10) {
                await this.scanSichern(deviceId);
            }
        }
        return 'gefragt';
    }

    /**
     * Rueckzug nach einer Stoerung: 5, 10, 20, 30 Minuten Ruhe fuer dieses Geraet.
     *
     * Am 13.11.2026 lehnte die Waschmaschine waehrend des Scans Verbindungen ab, die Spuelmaschine
     * war eine Minute ganz weg. Wer dann weiterfragt, macht es schlimmer.
     *
     * @param {string} deviceId Geraete-ID
     * @param {object} z Scan-Zustand des Geraets
     * @param {string} grund was schiefging
     */
    scanRueckzug(deviceId, z, grund) {
        z.fehler++;
        z.wachBis = 0;
        const pause = leafscan.rueckzugMs(z.fehler);
        z.pauseBis = Date.now() + pause;
        z.schonBis = z.pauseBis + 3600000;
        this.log.info(
            `${deviceId}: leaf scan pausing ${pause / 60000} min after connection error ${z.fehler} in a row (${grund})`,
        );
    }

    /**
     * Eine Runde ueber alle Geraete, die gerade arbeiten.
     *
     * Ein Geraet im Standby liefert dieselben Zahlen wie vor einer Stunde - es zu fragen kostet
     * nur Aufmerksamkeit, die es waehrend eines Programms nicht mehr hat. Die Statusnummern
     * stammen aus der Miele-Beschreibung: 1 ist "aus", 7 "Standby". Alles darueber heisst,
     * dass etwas laeuft.
     */
    async leafVerlaufRunde() {
        for (const deviceId of Object.keys(this.devices || {})) {
            const st = await this.getStateAsync(`${deviceId}.state.status`);
            const nr = st && Number(st.val);
            if (!nr || nr === 1 || nr === 7) {
                continue;
            }
            // Waehrend einer Feinaufzeichnung schweigt die normale Runde - beide zusammen
            // waeren die doppelte Last auf einem Modul, das nur eine Verbindung bedient.
            if (this.feinTimer && this.feinTimer[deviceId]) {
                continue;
            }
            try {
                await this.leafVerlaufSchreiben(deviceId);
            } catch (e) {
                this.log.debug(`${deviceId}: history not written - ${e.message}`);
            }
        }
    }

    /**
     * Die reinen Werte eines Leafs - ohne Typangaben.
     *
     * Der Typ interessiert bei der Auswertung nicht und blaeht jeden Datenpunkt auf. Grosse
     * Ganzzahlen kommen als BigInt und muessen fuer JSON umgewandelt werden; Zeichenketten
     * stehen als Puffer mit Nullen am Ende, die abgeschnitten gehoeren.
     *
     * Stand hier zweimal - im Scan und beim Verlaufschreiben. Eine Kopie haette bedeutet, dass
     * beide Ablagen bei der naechsten Aenderung auseinanderlaufen.
     *
     * @param res Antwort der Leaf-Abfrage
     */
    leafFelder(res) {
        return this.leafLesen(res).werte;
    }

    /**
     * Die entschluesselten Bytes eines Leafs als Hex-Text - fuer Antworten, die der Parser nicht
     * versteht. Auf 4000 Zeichen begrenzt, damit ein grosses Leaf den Datenpunkt nicht sprengt.
     *
     * @param res Antwort der Leaf-Abfrage
     * @returns {string|null} Hex-Text, null wenn auch das Entschluesseln scheitert
     */
    leafRoh(res) {
        try {
            return this.mc.decryptResponse(res.headers['x-signature'], res.body).toString('hex').slice(0, 4000);
        } catch {
            return null;
        }
    }

    /**
     * Das Scan-Ergebnis schreiben - vollstaendig und ohne Kennungen.
     *
     * scanJson enthaelt alles, was das Geraet geantwortet hat, also auch Seriennummer (2/145),
     * Modulnummer (14/1566), MAC (14/1571) und IP/WLAN-Name (14/1573). Zum Teilen in Foren oder
     * Fehlerberichten dient scanJsonAnonym: dieselben Daten, diese Felder maskiert - siehe
     * leafscan.anonymisieren.
     *
     * @param {string} deviceId Geraete-ID
     * @param {object} bisher Scan-Ergebnis
     */
    async scanErgebnisSchreiben(deviceId, bisher) {
        await this.setStateAsync(ids.s(deviceId, 'scanJson'), { val: JSON.stringify(bisher), ack: true });
        const anonym = leafscan.anonymisieren(bisher, [deviceId]);
        await this.setStateAsync(ids.s(deviceId, 'scanJsonAnonym'), { val: JSON.stringify(anonym), ack: true });
    }

    /**
     * Ein gelesenes Leaf einmal auspacken - roh UND gedeutet.
     *
     * WARUM BEIDES. Der Verlauf braucht die ROHE Struktur: "[9, 0, 0, 40, 0, 0]" zeigt, dass
     * dort eine Wertehuelle steckt, und genau daran liess sich am 15.09.2026 nachweisen, dass
     * der Adapter bis dahin die falsche Stelle las. Die Datenpunkte brauchen den GEDEUTETEN
     * Wert - 40 Grad, nicht die Huelle.
     *
     * Und beides aus EINEM Abruf: Ein Miele-Modul bedient nur eine Verbindung; dasselbe Leaf
     * zweimal zu lesen, waere die doppelte Last fuer dieselbe Auskunft.
     *
     * @param res Antwort der Leaf-Abfrage
     * @returns {{werte: object, fields: object}} werte = flach fuer den Verlauf,
     *          fields = wie parseLeaf sie liefert, fuer die Datenpunkte
     */
    leafLesen(res) {
        const plain = this.mc.decryptResponse(res.headers['x-signature'], res.body);
        const { fields } = dop2.parseLeaf(plain);
        const werte = {};
        for (const [idx, f] of Object.entries(fields || {})) {
            werte[idx] = MieleLocal.reinerWert(f && f.value);
        }
        return { werte, fields };
    }

    /**
     * Was ein gelesenes Leaf hergibt, als Datenpunkte anlegen und schreiben.
     *
     * DIE REGEL: ES GIBT NUR, WAS DAS GERAET LIEFERT.
     * Die Namenstabelle kennt ueber dreihundert Felder aus fremden Projekten - Waschmaschine,
     * Backofen, Kaffeemaschine, Kommunikationsmodul. Sie alle anzulegen, hiesse jedem Nutzer
     * einen Baum voller Nullen hinzustellen, in dem eine echte Null nicht mehr auffaellt.
     * Deshalb entsteht ein Datenpunkt in dem Augenblick, in dem das Geraet das Feld zum ersten
     * Mal beantwortet - und sonst nie.
     *
     * WAS ES AN ZUSAETZLICHER LAST KOSTET: nichts. Geschrieben wird aus Abrufen, die ohnehin
     * laufen (Verlauf, Feinaufzeichnung, Eco-Abfrage). Es kommt kein einziger Aufruf hinzu.
     *
     * @param {string} deviceId Geraete-ID
     * @param {string} leaf    "2/6195"
     * @param {object} fields  wie parseLeaf sie liefert
     * @returns {number} wie viele Werte geschrieben wurden
     */
    async geraeteWerteSchreiben(deviceId, leaf, fields) {
        if (!this.config.leafStates) {
            return 0;
        }
        const deutsch = this.config.germanNames !== false;
        let defs;
        try {
            defs = datenpunkte.fuerLeaf(leaf, fields, deutsch);
        } catch (e) {
            this.log.debug(`${deviceId}: ${leaf} could not be decoded - ${e.message}`);
            return 0;
        }
        if (!defs.length) {
            return 0;
        }

        if (!this._dpAngelegt) {
            this._dpAngelegt = {};
        }
        const bekannt = this._dpAngelegt[deviceId] || (this._dpAngelegt[deviceId] = {});
        let geschrieben = 0;
        let laeuft = null;
        for (const d of defs) {
            const id = `${deviceId}.detail.${d.kanal}.${d.sub}`;
            /*
             * Endstand der Antriebsenergie halten (2/6195 Feld 16).
             *
             * Das Geraet nullt den Zaehler beim Uebergang in den Ruhezustand. Steht kein Programm,
             * bleibt deshalb der letzte Wert groesser 0 stehen - der Datenpunkt bedeutet
             * "laufendes oder zuletzt beendetes Programm", wie eco.water. Siehe
             * ecoRegel.endstandHalten.
             */
            if (leaf === `${ECO_LEAF.unit}/${ECO_LEAF.attr}` && d.wert === 0 && d.sub === 'energyConsumed') {
                if (laeuft === null) {
                    const st = await this.getStateAsync(`${deviceId}.state.status`);
                    laeuft = !!(st && (st.val === 5 || st.val === 6));
                }
                const alt = laeuft ? null : await this.getStateAsync(id);
                const { gehalten } = ecoRegel.endstandHalten(
                    { 16: alt && typeof alt.val === 'number' ? alt.val : null },
                    { 16: 0 },
                    laeuft,
                );
                if (gehalten.length) {
                    continue;
                }
            }
            if (!bekannt[id]) {
                // Der Kanal einmal je Geraet - extendObject ist genuegsam, aber nicht umsonst.
                if (!bekannt[`kanal:${d.kanal}`]) {
                    await this.extendObjectAsync(`${deviceId}.detail`, {
                        type: 'channel',
                        common: { name: namen.text('Geräteinterne Werte', 'Device internals', deutsch) },
                        native: {},
                    });
                    await this.extendObjectAsync(`${deviceId}.detail.${d.kanal}`, {
                        type: 'channel',
                        common: { name: datenpunkte.kanalName(d.kanal, deutsch) },
                        native: {},
                    });
                    bekannt[`kanal:${d.kanal}`] = true;
                }
                await this.extendObjectAsync(id, { type: 'state', common: d.common, native: { leaf } });
                bekannt[id] = true;
            }
            await this.setStateChangedAsync(id, { val: d.wert, ack: true });
            geschrieben++;
        }
        return geschrieben;
    }

    /**
     * Aus dem geparsten Feld den blossen Wert holen - notfalls durch mehrere Schichten.
     *
     * WARUM DAS NOETIG IST. dop2.parseLeaf liefert je Feld ein Paar aus Typ und Wert. Bei
     * einfachen Zahlen ist das harmlos, bei Listen aber nicht: Deren Wert ist selbst wieder
     * eine Liste solcher Paare. Wer nur die oberste Schicht abstreift, speichert am Ende
     * "[{'type':'u8','value':3},...]" statt "[3,...]".
     *
     * Am 05.09.2026 im Verlauf der Waschmaschine gesehen: Die aufgezeichneten Werte waren
     * unlesbar und damit fuer jede Auswertung wertlos - man konnte nicht einmal erkennen, ob
     * sich ein Feld ueberhaupt geaendert hatte oder nur die Reihenfolge im Objekt.
     *
     * BigInt wird zu Number, weil JSON es sonst nicht darstellen kann; Puffer werden zu Text
     * ohne die Nullen am Ende.
     *
     * @param v geparstes Feld, auch verschachtelt
     */
    static reinerWert(v) {
        // Die Umsetzung steht in lib/dop2.js - lib/datenpunkte.js braucht sie ebenso, und zwei
        // Kopien waeren beim naechsten Umbau auseinandergelaufen.
        return dop2.reinerWert(v);
    }

    /**
     * EIN Leaf engmaschig mitschreiben - fuer Vorgaenge, die schneller sind als drei Minuten.
     *
     * WARUM ES DAS BRAUCHT
     * Der normale Verlauf tastet alle drei Minuten alle gefundenen Leafs ab. Fuer die Frage,
     * welches Feld sich mit dem Programm bewegt, reicht das. Fuer schaltende Verbraucher
     * reicht es nicht: Am 06.09.2026 zeigte die Messsteckdose, dass das Heizelement der
     * Waschmaschine im Minutentakt zwischen 2337 W und Standby springt. Ein Feld, das diesen
     * Zustand traegt, ist bei Drei-Minuten-Abtastung nicht von Rauschen zu unterscheiden -
     * jede Messung faellt in einen zufaelligen Takt.
     *
     * WAS ES KOSTET: nichts zusaetzlich. Statt zehn Leafs alle drei Minuten wird eines alle
     * zwanzig Sekunden gelesen - dieselbe Anzahl Anfragen je Minute, aber neunfach feiner
     * aufgeloest. Die normale Runde setzt derweil fuer dieses Geraet aus (siehe
     * leafVerlaufRunde); ohne das waere es die doppelte Last.
     *
     * Sie laeuft nur, solange das Geraet arbeitet, und schaltet sich selbst ab, wenn das
     * Programm endet - eine vergessene Feinaufzeichnung wuerde das Modul sonst im Standby
     * mit einer Anfrage alle zwanzig Sekunden beschaeftigen.
     *
     * @param deviceId Geraete-ID
     * @param schluessel Leaf-Schluessel, etwa "2/6192"
     */
    async leafVerlaufFeinRunde(deviceId, schluessel) {
        const dev = this.devices && this.devices[deviceId];
        if (!dev) {
            return;
        }
        const st = await this.getStateAsync(`${deviceId}.state.status`);
        const nr = st && Number(st.val);
        if (!nr || nr === 1 || nr === 7) {
            this.log.info(`${deviceId}: fine recording ${schluessel} ended - appliance idle`);
            await this.setStateAsync(ids.s(deviceId, 'trendLeaf'), { val: '', ack: true });
            this.feinAbschalten(deviceId);
            return;
        }

        const [unit, attr] = String(schluessel).split('/').map(Number);
        if (!unit || !attr) {
            return;
        }

        const alt = await this.getStateAsync(ids.s(deviceId, 'trendJson'));
        let verlauf = {};
        try {
            verlauf = JSON.parse((alt && alt.val) || '{}') || {};
        } catch {
            verlauf = {};
        }

        const jetzt = Date.now();
        const lies = async was => {
            const s2 = await this.getStateAsync(`${deviceId}.state.${was}`);
            return s2 ? s2.val : null;
        };
        verlauf = leafverlauf.zustandAufnehmen(
            verlauf,
            {
                programm: await lies('programText'),
                phase: await lies('programPhaseText'),
                status: await lies('statusText'),
                sollTemp: await lies('targetTemperature'),
                drehzahl: await lies('spinningSpeed'),
            },
            jetzt,
        );

        try {
            const res = await dev.api.readDop2(dev.route, unit, attr, 0, 0, leafscan.SCAN_TIMEOUT_MS);
            /*
             * Eine Absage zaehlt wie ein Fehlschlag.
             *
             * Ein 503 heisst "gerade beschaeftigt" und ist fuer sich harmlos - die naechste
             * Runde kommt ohnehin erst in zwanzig Sekunden. Kommt er aber dauerhaft, ist das
             * Geraet fuer diese Aufzeichnung nicht zu haben, und weiterzufragen kostet es nur
             * Aufmerksamkeit, die es fuer sein Programm braucht.
             */
            if (res.status !== 200) {
                await this.feinFehlschlag(deviceId, schluessel, `HTTP ${res.status}`);
            }
            if (res.status === 200 && res.headers['x-signature']) {
                const { werte: felder, fields } = this.leafLesen(res);
                if (felder && Object.keys(felder).length) {
                    if (this.feinFehler) {
                        this.feinFehler[deviceId] = 0;
                    }
                    await this.geraeteWerteSchreiben(deviceId, schluessel, fields);
                    verlauf = leafverlauf.aufnehmen(verlauf, schluessel, felder, jetzt);
                    await this.setStateAsync(ids.s(deviceId, 'trendJson'), { val: JSON.stringify(verlauf), ack: true });
                    const u = leafverlauf.umfang(verlauf);
                    await this.setStateAsync(ids.s(deviceId, 'trendSize'), {
                        val: `${u.leafs} leafs, ${u.felder} fields, ${u.wechsel} changes`,
                        ack: true,
                    });
                }
            }
        } catch (e) {
            this.log.debug(`${deviceId}: fine recording ${schluessel} - ${e.message}`);
            await this.feinFehlschlag(deviceId, schluessel, e.message);
        }
    }

    /**
     * Nach mehreren Fehlschlaegen in Folge aufhoeren zu fragen.
     *
     * WARUM DAS NOETIG IST. Der Leaf-Scan kennt diese Bremse seit jeher (leafscan,
     * ABSAGEN_JE_ADRESSE) - die Feinaufzeichnung fragte stur weiter. Am 07.09.2026 waehrend
     * eines langen Baumwollprogramms beobachtet: Nach einem Adapterneustart beantwortete die
     * Waschmaschine die Abfrage auf 2/6192 nicht mehr, und alle zwanzig Sekunden lief eine
     * weitere in einen Timeout. Das Modul war mit dem laufenden Programm ausgelastet; jede
     * zusaetzliche Anfrage machte es schlimmer, und aufgezeichnet wurde ohnehin nichts mehr.
     *
     * Fuenf Fehlschlaege in Folge sind die Grenze - dieselbe wie beim Scan. Ein einzelner
     * Aussetzer kommt vor und darf die Aufzeichnung nicht beenden; fuenf hintereinander
     * heissen, dass das Geraet gerade nicht kann.
     *
     * Abgeschaltet wird sichtbar: Der Datenpunkt wird geleert, damit niemand eine
     * Aufzeichnung vermutet, die nicht laeuft - genau diese stille Taeuschung war der Fehler,
     * der in 0.3.26 und 0.3.27 dreimal auftrat.
     *
     * @param deviceId Geraete-ID
     * @param schluessel Leaf-Schluessel
     * @param grund Grund des Fehlschlags fuer das Log
     */
    async feinFehlschlag(deviceId, schluessel, grund) {
        if (!this.feinFehler) {
            this.feinFehler = {};
        }
        this.feinFehler[deviceId] = (this.feinFehler[deviceId] || 0) + 1;
        if (this.feinFehler[deviceId] < FEIN_FEHLSCHLAEGE_MAX) {
            return;
        }
        this.feinFehler[deviceId] = 0;

        /*
         * Langsamer werden, nicht aufgeben.
         *
         * Zuerst schaltete die Bremse die Aufzeichnung nach fuenf Fehlschlaegen ab. Das war zu
         * grob: Ein Modul, das den Zwanzig-Sekunden-Takt nicht mitmacht, schafft den
         * Vierzig-Sekunden-Takt oft muehelos - und eine gedehnte Aufzeichnung ist immer noch
         * feiner als die normale Runde alle drei Minuten. Erst wenn auch der laengste Takt
         * nichts liefert, wird abgeschaltet.
         */
        if (!this.feinTakt) {
            this.feinTakt = {};
        }
        const alt = this.feinTakt[deviceId] || FEIN_TAKT_MS;
        const neu = alt * 2;
        if (neu <= FEIN_TAKT_MAX_MS) {
            this.feinTakt[deviceId] = neu;
            this.log.info(
                `${deviceId}: fine recording ${schluessel} slowed down to ` + `${neu / 1000} seconds (last: ${grund}).`,
            );
            this.feinAbschalten(deviceId);
            this.feinTimer[deviceId] = this.setInterval(
                () => this.leafVerlaufFeinRunde(deviceId, schluessel).catch(() => {}),
                neu,
            );
            return;
        }
        this.log.warn(
            `${deviceId}: fine recording ${schluessel} ended - no answer even at ` +
                `${alt / 1000}-second intervals (last: ${grund}).`,
        );
        delete this.feinTakt[deviceId];
        await this.setStateAsync(ids.s(deviceId, 'trendLeaf'), { val: '', ack: true });
        this.feinAbschalten(deviceId);
    }

    /**
     * Nach einem Adapterstart die Feinaufzeichnung wieder anwerfen, wo eine eingetragen ist.
     *
     * Der Datenpunkt ueberlebt den Neustart, der Timer nicht - ohne das hier bleibt eine
     * Aufzeichnung stehen, die laut Datenpunkt laeuft.
     */
    async feinFortsetzen() {
        if (!this.feinTimer) {
            this.feinTimer = {};
        }
        for (const deviceId of Object.keys(this.devices || {})) {
            const st = await this.getStateAsync(ids.s(deviceId, 'trendLeaf'));
            const wunsch = String((st && st.val) || '').trim();
            if (!wunsch || this.feinTimer[deviceId]) {
                continue;
            }
            this.log.info(`${deviceId}: fine recording ${wunsch} resumed after restart`);
            this.feinTimer[deviceId] = this.setInterval(
                () => this.leafVerlaufFeinRunde(deviceId, wunsch).catch(() => {}),
                20000,
            );
        }
    }

    /**
     * Nach einem Adapterstart die Leaf-Scans wieder anwerfen, deren Schalter noch steht.
     *
     * Der Schalter ueberlebt den Neustart, die Schleife nicht.
     */
    async scanFortsetzen() {
        for (const deviceId of Object.keys(this.devices || {})) {
            const st = await this.getStateAsync(ids.s(deviceId, 'scan'));
            if (!st || st.val !== true) {
                continue;
            }
            this.log.info(`${deviceId}: leaf scan resumed after restart`);
            this.scanPlanerStarten();
        }
    }

    /**
     * Die Feinaufzeichnung eines Geraets anhalten.
     *
     * @param deviceId Geraete-ID
     */
    feinAbschalten(deviceId) {
        if (this.feinTimer && this.feinTimer[deviceId]) {
            this.clearInterval(this.feinTimer[deviceId]);
            delete this.feinTimer[deviceId];
        }
    }

    /**
     * Die gefundenen Leafs erneut lesen und jede Wertaenderung festhalten.
     *
     * WARUM DAS NOETIG IST
     * Der Scan sagt nur, WELCHE Adressen antworten. Ein Leaf mit siebenundvierzig Feldern ist
     * damit noch immer eine Wand aus Zahlen. Erst der Verlauf zeigt, welche davon sich mit der
     * Maschine bewegen - und nur solche Felder koennen eine Messung tragen. Die Energie, die
     * in 2/6195 nachweislich nicht steckt, koennte in einem der neu gefundenen Nachbarn liegen
     * (2/6192 und 2/6193, gefunden am 05.09.2026); sichtbar wird das nur, wenn man sie
     * waehrend eines Programms mitschreibt.
     *
     * WIE OFT: Alle paar Minuten, und nur solange etwas laeuft. Ein Geraet im Standby liefert
     * ohnehin dieselben Zahlen, und jede Anfrage dorthin ist eine, die es waehrend eines
     * Programms nicht beantworten kann.
     *
     * WAS ES KOSTET: eine Anfrage je gefundenem Leaf. Das sind derzeit sechs - deutlich
     * weniger als ein Scan-Durchgang, und mit derselben Pause dazwischen.
     *
     * @param deviceId Geraete-ID
     */
    async leafVerlaufSchreiben(deviceId) {
        const dev = this.devices && this.devices[deviceId];
        if (!dev) {
            return;
        }
        // Die Datenpunkte anlegen, falls es sie noch nicht gibt - der Verlauf laeuft auch
        // ohne vorherigen Scan an, sobald Treffer gespeichert sind. erzwingen, weil die
        // Feinaufzeichnung sonst still ins Leere schriebe.
        await this.ensureSammlungObjects(deviceId, true);

        const stand = await this.getStateAsync(ids.s(deviceId, 'scanJson'));
        let gefunden = {};
        try {
            gefunden = JSON.parse((stand && stand.val) || '{}') || {};
        } catch {
            return;
        }
        const leafs = Object.entries(gefunden)
            .filter(([, v]) => v && v.antwortet)
            .map(([k]) => k);
        if (!leafs.length) {
            return;
        }

        const alt = await this.getStateAsync(ids.s(deviceId, 'trendJson'));
        let verlauf = {};
        try {
            verlauf = JSON.parse((alt && alt.val) || '{}') || {};
        } catch {
            verlauf = {};
        }

        const jetzt = Date.now();
        /*
         * Den Zustand mitschreiben - ohne ihn ist keine Zahlenreihe zu deuten.
         *
         * "608, 368, -378" wird erst zur Aussage, wenn danebensteht, ob die Maschine wusch,
         * spuelte oder schleuderte.
         */
        const lies = async was => {
            const st = await this.getStateAsync(`${deviceId}.state.${was}`);
            return st ? st.val : null;
        };
        verlauf = leafverlauf.zustandAufnehmen(
            verlauf,
            {
                programm: await lies('programText'),
                phase: await lies('programPhaseText'),
                status: await lies('statusText'),
                sollTemp: await lies('targetTemperature'),
                drehzahl: await lies('spinningSpeed'),
            },
            jetzt,
        );

        let gelesen = 0;
        for (const schluessel of leafs) {
            const [unit, attr] = schluessel.split('/').map(Number);
            if (!unit || !attr) {
                continue;
            }
            try {
                const res = await dev.api.readDop2(dev.route, unit, attr, 0, 0, leafscan.SCAN_TIMEOUT_MS);
                if (res.status !== 200 || !res.headers['x-signature']) {
                    continue;
                }
                const { werte: felder, fields } = this.leafLesen(res);
                if (felder && Object.keys(felder).length) {
                    await this.geraeteWerteSchreiben(deviceId, schluessel, fields);
                    verlauf = leafverlauf.aufnehmen(verlauf, schluessel, felder, jetzt);
                    gelesen++;
                }
            } catch {
                /* ein Fehlschlag beendet die Runde nicht */
            }
            await new Promise(r => this.setTimeout(r, leafscan.PAUSE_MS));
        }
        if (!gelesen) {
            return;
        }

        await this.setStateAsync(ids.s(deviceId, 'trendJson'), { val: JSON.stringify(verlauf), ack: true });
        const u = leafverlauf.umfang(verlauf);
        await this.setStateAsync(ids.s(deviceId, 'trendSize'), {
            val: `${u.leafs} leafs, ${u.felder} fields, ${u.wechsel} value changes`,
            ack: true,
        });
    }

    /**
     * Die Leaf-Suche anwerfen, sobald ein Geraet eingeschaltet wird.
     *
     * WOZU. Ein Geraet, das die meiste Zeit aus ist, wird sonst nie durchsucht: Der Scan
     * braucht ein waches Modul, und wer soll den Schalter genau dann umlegen? Beim Backofen
     * ist das der Regelfall - er stand am 08.09.2026 als einziges der drei Geraete mit einer
     * voellig leeren Suche da, waehrend Wasch- und Spuelmaschine laengst Treffer hatten.
     *
     * WANN. Beim Uebergang von "Aus" (Status 1) auf alles andere, und nur bei einem Geraet,
     * dessen Suche noch NIE gelaufen ist. Damit kann diese Automatik keine Entscheidung
     * ueberstimmen: Wer den Schalter bewusst ausmacht, hat dann schon Adressen im Ergebnis,
     * und es bleibt aus. Der Dauerlauf selbst parkt sich, sobald das Geraet wieder aus ist.
     *
     * WARUM ABSCHALTBAR UND AUS. Der Adapter laeuft auch bei anderen Leuten. Deren Geraete
     * ungefragt zu befragen, waere nicht in Ordnung - auch wenn der Scan nur liest.
     *
     * @param deviceId Geraete-ID
     * @param vorher vorheriger Statuswert
     * @param nachher neuer Statuswert
     */
    async leafScanBeimEinschalten(deviceId, vorher, nachher) {
        if (!this.config.leafScanAuto) {
            return;
        }
        const schalter = await this.getStateAsync(ids.s(deviceId, 'scan'));
        const bisher = await this.getStateAsync(ids.s(deviceId, 'scanJson'));
        let stand = {};
        try {
            stand = JSON.parse((bisher && bisher.val) || '{}') || {};
        } catch {
            stand = {};
        }

        if (
            !leafscan.beimEinschaltenStarten({
                an: true,
                vorher,
                nachher,
                schalter: schalter && schalter.val,
                geprueft: Object.keys(stand).length > 0,
            })
        ) {
            return;
        }

        this.log.info(
            `${deviceId}: switched on - starting the leaf search ` +
                `(${leafscan.adressen().length} addresses, runs over many passes).`,
        );
        await this.ensureSammlungObjects(deviceId, true);
        await this.setStateAsync(ids.s(deviceId, 'scan'), { val: true, ack: true });
        this.scanPlanerStarten();
    }

    async onStateChange(id, state) {
        if (!state || state.ack) {
            return;
        } // nur echte Nutzerbefehle
        const parts = id.split('.'); // miele-local.0.<serial>.control.<sub>

        /*
         * Handeingaben der Datensammlung.
         *
         * Sie stehen unter "sammlung", nicht unter "control", und schalten nichts am Geraet -
         * deshalb vor der Steuerungspruefung und unabhaengig von allowControl. Wer Werte aus
         * der Miele-App nachtraegt, will nicht erst die Geraetesteuerung freischalten muessen.
         */
        /*
         * Den Leaf-Scan anstossen.
         *
         * Steht wie die Handeingaben unter "sammlung" und schaltet nichts am Geraet - der
         * Scan liest ausschliesslich. Ausgeloest wird er von Hand, nicht von selbst: Er
         * belegt das Geraet ueber Minuten, und wann das passt, weiss nur der Mensch davor.
         */
        // Der Kanal heisst seit 0.3.38 "collection" (lib/ids.js). Bis 0.5.0 stand hier noch
        // 'sammlung' - Handeingaben, Scan-Schalter und Feinaufzeichnung kamen nie an.
        const scanIdx = parts.indexOf(ids.KANAL.collection);

        /*
         * Die Feinaufzeichnung ein- und ausschalten.
         *
         * Eingetragen wird die Leaf-Adresse, die beobachtet werden soll ("2/6192"); ein leeres
         * Feld schaltet ab. Zwanzig Sekunden sind kein frei gewaehlter Wert: Sie sind die
         * Grenze, bis zu der die Last der normalen Runde entspricht (siehe
         * leafVerlaufFeinRunde).
         */
        if (scanIdx > 0 && parts[scanIdx + 1] === ids.SAMMLUNG.trendLeaf) {
            const geraet = parts[scanIdx - 1];
            const wunsch = String(state.val || '').trim();
            if (!this.feinTimer) {
                this.feinTimer = {};
            }
            this.feinAbschalten(geraet);
            await this.setStateAsync(id, { val: wunsch, ack: true });
            if (wunsch) {
                if (!this.feinFehler) {
                    this.feinFehler = {};
                }
                if (!this.feinTakt) {
                    this.feinTakt = {};
                }
                this.feinFehler[geraet] = 0;
                this.feinTakt[geraet] = FEIN_TAKT_MS;
                this.log.info(`${geraet}: fine recording ${wunsch} running, every ` + `${FEIN_TAKT_MS / 1000} seconds`);
                this.leafVerlaufFeinRunde(geraet, wunsch).catch(() => {});
                this.feinTimer[geraet] = this.setInterval(
                    () => this.leafVerlaufFeinRunde(geraet, wunsch).catch(() => {}),
                    FEIN_TAKT_MS,
                );
            } else {
                this.log.info(`${geraet}: fine recording switched off`);
            }
            return;
        }

        if (scanIdx > 0 && parts[scanIdx + 1] === ids.SAMMLUNG.scan) {
            if (state.val === true) {
                /*
                 * DER SCHALTER BLEIBT STEHEN - er bedeutet "scanne, bis fertig".
                 *
                 * Frueher war er ein Knopf fuer EINEN Durchgang von 40 Adressen und wurde
                 * sofort zurueckgesetzt. Bei 882 Adressen und einem Geraet, das nur im
                 * Leerlauf antwortet, haette jemand zwei Dutzend Mal danebenstehen muessen -
                 * der Scan kam in vier Wochen ueber 23 Adressen nicht hinaus.
                 *
                 * Jetzt laeuft er weiter, bis nichts mehr offen ist oder der Schalter umgelegt
                 * wird - seit 13.11.2026 langsam: je Geraet ein eigener Takt (lib/scanplaner.js),
                 * eine Anfrage je 25 s, im Programm gebremst (siehe leafscan.scanErlaubt).
                 */
                await this.setStateAsync(id, { val: true, ack: true });
                this.scanPlanerStarten();
            } else {
                await this.setStateAsync(id, { val: false, ack: true });
            }
            return;
        }

        const sIdx = parts.indexOf(ids.KANAL.collection);
        if (sIdx > 0 && typeof state.val === 'number' && state.val > 0) {
            const feld = parts[sIdx + 1];
            if (feld === ids.SAMMLUNG.inputEnergy || feld === ids.SAMMLUNG.inputWater) {
                await this.sammlungHandeingabe(parts[sIdx - 1], feld, state.val).catch(e =>
                    this.log.warn(`Manual input failed: ${e.message}`),
                );
                await this.setStateAsync(id, { val: state.val, ack: true });
            }
            return;
        }

        const idx = parts.indexOf('control');
        if (idx < 0) {
            return;
        }
        await befehle.verarbeiten(
            this,
            { id, deviceId: parts[idx - 1], sub: parts[idx + 1], val: state.val },
            {
                senden: (dev, opcode) =>
                    dev.api.put(
                        `Devices/${dev.route}/DOP2/${USER_REQ_UNIT}/${USER_REQ_LEAF}?idx1=0&idx2=0`,
                        buildUserRequest(opcode),
                    ),
                // Ein- und Ausschalten wie die Miele-App: 2/1586, Wecken, Rueckfall 2/1583.
                schalten: (dev, an) =>
                    einschalten.schalten(dev.api, dev.route, an, {
                        deviceType: dev.deviceType,
                        protocolVersion: dev.protocolVersion,
                        log: this.log,
                        name: parts[idx - 1],
                        warten: ms => new Promise(r => this.setTimeout(r, ms)),
                    }),
                nachErfolg: () => {
                    // Polling kurz pausieren, dann gezielt den neuen Zustand holen.
                    this.pausePollUntil = Date.now() + 2500;
                    if (this.pollTimer) {
                        this.clearTimeout(this.pollTimer);
                    }
                    this.setTimeout(async () => {
                        await this.pollAll();
                        this.schedulePoll(false);
                    }, 2600);
                },
            },
        );
    }

    startPush() {
        try {
            this.push = new MielePushListener({
                port: this.config.pushPort || 18082,
                crypto: this.mc,
                log: this.log,
                adapter: this,
                onEvent: async ev => {
                    // ev = { route, state }
                    const deviceId = ev.route.replace(/[^a-zA-Z0-9_-]/g, '_');
                    if (this.devices[deviceId] && ev.state) {
                        await this.applyState(deviceId, ev.state);
                        this.schedulePoll(false);
                    }
                },
            });
            this.push.start();
            this.log.info(`Push listener active on port ${this.config.pushPort || 18082}.`);
        } catch (e) {
            this.log.warn(`Failed to start push listener: ${e.message}. Polling fallback remains active.`);
        }
    }

    /**
     * Die gesammelten Datensaetze aller Geraete als CSV-Datei ablegen.
     *
     * WARUM ALS DATEI UND NICHT ALS TEXT. Der Admin kann eine Antwort nur anzeigen, nicht
     * speichern; eine Sammlung mit sechzig Zyklen und vierzig Rohfeldern will aber niemand aus
     * einem Meldungsfenster herauskopieren. Abgelegt wird sie deshalb im Dateibereich der
     * Instanz, und der Admin bekommt nur die Adresse - ein Klick, und die Tabelle liegt im
     * Download-Ordner.
     *
     * Das dafuer noetige meta-Objekt entsteht erst beim ersten Ausdruck. Wer die Diagnose nie
     * benutzt, bekommt dadurch auch kein zusaetzliches Objekt in seine Instanz.
     *
     * @returns {Promise<{url: string, datei: string, zeilen: number}>} Adresse und Name der Datei sowie die Zahl der Zeilen
     */
    async sammlungAlsCsv() {
        const geraete = [];
        let zeilen = 0;
        for (const deviceId of Object.keys(this.devices || {})) {
            let saetze = [];
            try {
                const s = await this.getStateAsync(ids.s(deviceId, 'records'));
                saetze = JSON.parse((s && s.val) || '[]') || [];
            } catch (e) {
                this.log.debug(`CSV: ${deviceId} has no readable collection (${e.message})`);
            }
            let name = deviceId;
            try {
                const o = await this.getObjectAsync(deviceId);
                const n = o && o.common && o.common.name;
                name = (typeof n === 'string' ? n : n && (n.de || n.en)) || deviceId;
            } catch {
                /* der Geraetename ist nur Beiwerk */
            }
            zeilen += saetze.length;
            geraete.push({ id: deviceId, name, saetze });
        }

        const version = (this.common && this.common.version) || paket.version || undefined;
        const jetzt = new Date();
        const text = csvBauer.csvBauen(geraete, version);
        const datei = csvBauer.dateiname(jetzt);
        // Der Dateibereich haengt an einem Objekt vom Typ meta - ohne das schlaegt writeFile fehl.
        await this.setForeignObjectNotExistsAsync(this.namespace, {
            type: 'meta',
            common: { name: 'Dateien', type: 'meta.user' },
            native: {},
        });
        await this.writeFileAsync(this.namespace, datei, text);

        /*
         * Die Auswertung als zweite Datei.
         *
         * Sie beantwortet die Frage, wegen der die Sammlung ueberhaupt laeuft - welches Feld
         * das Wasser ist -, und zwar je Feld eine Zeile statt je Zyklus. Ein Fehlschlag hier
         * darf den Hauptausdruck nicht mitreissen: Der ist auch allein brauchbar.
         */
        let befundDatei = null;
        try {
            befundDatei = csvBauer.befundDateiname(jetzt);
            await this.writeFileAsync(this.namespace, befundDatei, csvBauer.befundCsv(geraete, version));
        } catch (e) {
            befundDatei = null;
            this.log.warn(`CSV: the evaluation could not be stored (${e.message})`);
        }

        this.log.info(
            `Collection stored as CSV: ${datei} (${zeilen} records)${
                befundDatei ? `, evaluation in ${befundDatei}` : ''
            }`,
        );
        return { url: `/files/${this.namespace}/${datei}`, datei, zeilen, befundDatei };
    }

    // --- Admin-Nachrichten (OAuth-Login) ---
    async onMessage(obj) {
        if (!obj || !obj.command) {
            return;
        }
        if (obj.command.startsWith('dm:')) {
            // Beantwortet der Device-Manager selbst (lib/geraetemanager.js).
            return;
        }
        try {
            if (obj.command === 'getAuthUrl') {
                const cc = (obj.message && obj.message.country) || this.config.country || 'de';
                const { url, challenge } = cloud.buildAuthorizeUrl(cc);
                this.oauth[challenge.state] = challenge;
                this.log.info(`Login URL (open in browser): ${url}`);
                // `openUrl` lässt den Admin die Login-Seite im Browser öffnen.
                this.sendTo(obj.from, obj.command, { openUrl: url, state: challenge.state }, obj.callback);
                return;
            }
            if (obj.command === 'submitRedirect') {
                const redirectUrl = obj.message && obj.message.redirectUrl;
                const region = (obj.message && obj.message.region) || this.config.region || 'EU';
                if (!redirectUrl) {
                    throw new Error('No redirect URL provided.');
                }
                // passenden challenge über state finden
                let challenge = null;
                try {
                    const q = redirectUrl.slice(redirectUrl.indexOf('?') + 1);
                    const st = new URLSearchParams(q).get('state');
                    challenge = st ? this.oauth[st] : null;
                } catch {
                    /* ignore */
                }
                if (!challenge) {
                    challenge = Object.values(this.oauth).pop();
                }
                if (!challenge) {
                    throw new Error('No active login challenge. Please generate a new login URL.');
                }

                const code = cloud.parseRedirectUrl(redirectUrl, challenge.state);
                const tokens = await cloud.exchangeCode(challenge, code);
                const gk = await cloud.fetchGroupKey(tokens.access_token, region);
                delete this.oauth[challenge.state];
                this.sendTo(
                    obj.from,
                    obj.command,
                    {
                        native: {
                            groupId: gk.groupId,
                            groupKey: gk.groupKey,
                            refreshToken: tokens.refresh_token || '',
                            country: challenge.cc,
                            region,
                        },
                        saveConfig: true,
                        result: `${gk.devices.length} device(s) found in household. GroupKey saved.`,
                    },
                    obj.callback,
                );
                return;
            }
            if (obj.command === 'discover') {
                const list = await discover(6000, m => this.log.debug(m), this);
                this.sendTo(
                    obj.from,
                    obj.command,
                    {
                        devices: list.map(d => ({
                            ip: d.ip,
                            techType: d.techType,
                            deviceType: Number(d.txt.devicetype),
                            group: d.txt.group,
                        })),
                    },
                    obj.callback,
                );
                return;
            }
            if (obj.command === 'csvExport') {
                const { url, zeilen, datei, befundDatei } = await this.sammlungAlsCsv();
                this.sendTo(
                    obj.from,
                    obj.command,
                    {
                        openUrl: url,
                        // Nach dem Öffnen nicht die Konfiguration speichern - es wurde nichts geändert.
                        saveConfig: false,
                        result: `${zeilen} records in ${datei}${befundDatei ? ` · evaluation: ${befundDatei}` : ''}`,
                    },
                    obj.callback,
                );
                return;
            }
        } catch (e) {
            this.sendTo(obj.from, obj.command, { error: e.message }, obj.callback);
        }
    }

    /**
     * Die Uhr der Geraete auf Ortszeit halten (Einstellung keepDeviceClock, Standard aus).
     *
     * Liest je Geraet Settings/TimeSync. Nur Geraete, die dort mit 200 antworten, werden
     * beachtet (G5840/WCR860 liefern 503 und bleiben unberuehrt). Weicht DateTime mehr als
     * 2 Minuten von der Ortszeit des ioBroker-Prozesses ab, stellt ein PUT mit nur
     * {"DateTime":[...]} die Uhr; NTPEnabled, UTCOffset und TimeMaster bleiben, wie sie sind.
     * Anlass: Ein Backofen H2469BP blieb am 25.10.2026 nach der Rueckstellung auf Winterzeit
     * eine Stunde vor - siehe lib/uhrzeit.js.
     */
    async geraeteuhrenPruefen() {
        const zone = uhrzeit.zeitzone();
        for (const [deviceId, dev] of Object.entries(this.devices || {})) {
            if (this.stopping) {
                return;
            }
            const res = `Devices/${dev.route}/Settings/TimeSync/`;
            let ts;
            try {
                ts = await dev.api.get(res);
            } catch (e) {
                this.log.debug(`Device clock ${deviceId}: TimeSync not readable (${e.message})`);
                continue;
            }
            const { abweichungS, setzen } = uhrzeit.pruefen(ts, Date.now(), zone);
            if (abweichungS === null) {
                this.log.debug(`Device clock ${deviceId}: TimeSync without usable DateTime`);
                continue;
            }
            await this.uhrObjekteAnlegen(deviceId);
            await this.setStateAsync(`${deviceId}.info.timeSync.lastDeviation`, { val: abweichungS, ack: true });
            if (!setzen) {
                this.log.debug(`Device clock ${deviceId}: deviation ${abweichungS} s, within limit`);
                continue;
            }
            const rumpf = uhrzeit.stellRumpf(Date.now(), zone);
            let status;
            try {
                status = await dev.api.put(res, rumpf);
            } catch (e) {
                this.log.warn(`Device clock ${deviceId}: setting the time failed (${e.message})`);
                continue;
            }
            if (status < 200 || status >= 300) {
                this.log.warn(`Device clock ${deviceId}: setting the time failed (HTTP ${status})`);
                continue;
            }
            let danach = null;
            try {
                danach = uhrzeit.abweichung(await dev.api.get(res), Date.now(), zone);
            } catch {
                /* Zuruecklesen ist nur Kontrolle */
            }
            const alt = ts.DateTime;
            const zwei = n => String(n).padStart(2, '0');
            const vorher = `${zwei(alt[3])}:${zwei(alt[4])}:${zwei(alt[5])}`;
            const vz = abweichungS > 0 ? '+' : '';
            const nachher = danach === null ? '' : ` - deviation now ${danach} s`;
            this.log.info(
                `Device clock ${deviceId}: was ${vorher} (${vz}${abweichungS} s against local time ${zone}), set to local time${nachher}`,
            );
            await this.setStateAsync(`${deviceId}.info.timeSync.lastSet`, { val: Date.now(), ack: true });
        }
    }

    /**
     * Die Datenpunkte fuer die Geraeteuhr anlegen (nur bei Geraeten mit lesbarem TimeSync).
     *
     * @param {string} deviceId Geraet
     */
    async uhrObjekteAnlegen(deviceId) {
        if (!this._uhrObjekte) {
            this._uhrObjekte = {};
        }
        if (this._uhrObjekte[deviceId]) {
            return;
        }
        const de = this.config.germanNames !== false;
        await this.objektNachziehen(`${deviceId}.info.timeSync`, {
            type: 'folder',
            common: { name: namen.text('Geräteuhr', 'Appliance clock', de) },
            native: {},
        });
        await this.objektNachziehen(`${deviceId}.info.timeSync.lastSet`, {
            type: 'state',
            common: {
                name: namen.text('Uhr zuletzt gestellt', 'Clock last set', de),
                type: 'number',
                role: 'date',
                read: true,
                write: false,
                def: 0,
            },
            native: {},
        });
        await this.objektNachziehen(`${deviceId}.info.timeSync.lastDeviation`, {
            type: 'state',
            common: {
                name: namen.text('Abweichung von der Ortszeit', 'Deviation from local time', de),
                type: 'number',
                role: 'value',
                unit: 's',
                read: true,
                write: false,
                def: 0,
            },
            native: {},
        });
        this._uhrObjekte[deviceId] = true;
    }

    /**
     * Den eingebauten Miele-Zeitdienst starten (Einstellung timeServer).
     *
     * Die Kommunikationsmodule holen ihre Uhrzeit per HTTP von ntp.mcs2.miele.com:80 - siehe
     * lib/zeitdienst.js. Ohne Internet bleibt die Antwort aus. Der Dienst beantwortet dieselbe
     * Abfrage im eigenen Netz; hinleiten muss man die Geraete per DNAT oder DNS (README).
     * Ein Fehler beim Start (Port belegt, Port < 1024 ohne Rechte) legt nur den Dienst still,
     * nicht den Adapter.
     */
    async zeitdienstStarten() {
        if (!this.config.timeServer) {
            // Abgeschaltet: einen alten "laeuft"-Wert nicht stehen lassen, aber nichts neu anlegen.
            const obj = await this.getObjectAsync('info.timeServer.running');
            if (obj) {
                await this.setStateAsync('info.timeServer.running', { val: false, ack: true });
            }
            return;
        }
        const de = this.config.germanNames !== false;
        await this.objektNachziehen('info.timeServer', {
            type: 'channel',
            common: { name: namen.text('Miele-Zeitdienst', 'Miele time server', de) },
            native: {},
        });
        await this.objektNachziehen('info.timeServer.clients', {
            type: 'channel',
            common: { name: namen.text('Abrufer', 'Requesting devices', de) },
            native: {},
        });
        const zustaende = [
            ['running', namen.text('Zeitdienst läuft', 'Time server running', de), 'boolean', 'indicator', false],
            ['requests', namen.text('Zeitabfragen gesamt', 'Time requests (total)', de), 'number', 'value', 0],
            ['lastRequest', namen.text('Letzte Zeitabfrage', 'Last time request', de), 'number', 'date', 0],
            ['lastClient', namen.text('Letzter Abrufer (IP)', 'Last requesting device (IP)', de), 'string', 'text', ''],
        ];
        for (const [id, name, type, role, def] of zustaende) {
            await this.objektNachziehen(`info.timeServer.${id}`, {
                type: 'state',
                common: { name, type, role, read: true, write: false, def },
                native: {},
            });
        }
        const bisher = await this.getStateAsync('info.timeServer.requests');
        this._zeitAbrufe = bisher && typeof bisher.val === 'number' ? bisher.val : 0;
        this._zeitClients = {};

        const port = Math.round(Number(this.config.timeServerPort)) || 8780;
        const bind = String(this.config.timeServerBind || '').trim();
        this.zeitdienst = new MieleZeitdienst({
            port,
            bind,
            log: this.log,
            onAbruf: (ip, zeit) => {
                // Nacheinander abarbeiten, damit zwei schnelle Abfragen keinen Zaehler verlieren.
                this._zeitKette = (this._zeitKette || Promise.resolve())
                    .then(() => this.zeitAbrufMerken(ip, zeit))
                    .catch(e => this.log.warn(`Time server: could not update states: ${e.message}`));
            },
        });
        try {
            await this.zeitdienst.start();
            this.log.info(`Miele time server listening on ${bind || '*'}:${port}`);
            registerUsedResource(this, 'tcpPort', bind ? { port, bind } : { port }).catch(() => {});
            await this.setStateAsync('info.timeServer.running', { val: true, ack: true });
        } catch (e) {
            this.zeitdienst = null;
            const hinweis =
                e.code === 'EACCES'
                    ? ' - ports below 1024 need extra rights; use a higher port and redirect/map 80 to it'
                    : e.code === 'EADDRINUSE'
                      ? ' - the port is already in use'
                      : '';
            this.log.error(`Miele time server could not start on ${bind || '*'}:${port}: ${e.message}${hinweis}`);
            await this.setStateAsync('info.timeServer.running', { val: false, ack: true });
        }
    }

    /**
     * Eine beantwortete Zeitabfrage in den Datenpunkten festhalten.
     *
     * @param {string} ip Absender
     * @param {number} zeit Zeitpunkt der Antwort in ms
     */
    async zeitAbrufMerken(ip, zeit) {
        if (this.stopping) {
            return;
        }
        this._zeitAbrufe = (this._zeitAbrufe || 0) + 1;
        await this.setStateAsync('info.timeServer.requests', { val: this._zeitAbrufe, ack: true });
        await this.setStateAsync('info.timeServer.lastRequest', { val: zeit, ack: true });
        await this.setStateAsync('info.timeServer.lastClient', { val: ip, ack: true });

        const kanal = `info.timeServer.clients.${ip.replace(this.FORBIDDEN_CHARS, '_').replace(/[.:]/g, '_')}`;
        let eintrag = this._zeitClients[kanal];
        if (!eintrag) {
            const de = this.config.germanNames !== false;
            await this.objektNachziehen(kanal, { type: 'channel', common: { name: ip }, native: {} });
            await this.objektNachziehen(`${kanal}.requests`, {
                type: 'state',
                common: {
                    name: namen.text('Zeitabfragen', 'Time requests', de),
                    type: 'number',
                    role: 'value',
                    read: true,
                    write: false,
                    def: 0,
                },
                native: {},
            });
            await this.objektNachziehen(`${kanal}.lastRequest`, {
                type: 'state',
                common: {
                    name: namen.text('Letzte Zeitabfrage', 'Last time request', de),
                    type: 'number',
                    role: 'date',
                    read: true,
                    write: false,
                    def: 0,
                },
                native: {},
            });
            const st = await this.getStateAsync(`${kanal}.requests`);
            eintrag = { anzahl: st && typeof st.val === 'number' ? st.val : 0 };
            this._zeitClients[kanal] = eintrag;
        }
        eintrag.anzahl++;
        await this.setStateAsync(`${kanal}.requests`, { val: eintrag.anzahl, ack: true });
        await this.setStateAsync(`${kanal}.lastRequest`, { val: zeit, ack: true });
    }

    async onUnload(callback) {
        this.stopping = true;
        try {
            // Was der langsame Scan seit der letzten Sicherung gefunden hat, nicht verlieren.
            for (const deviceId of Object.keys(this._scan || {})) {
                await this.scanSichern(deviceId, true).catch(() => {});
            }
            if (this.pollTimer) {
                this.clearTimeout(this.pollTimer);
            }
            if (this.discoveryTimer) {
                this.clearTimeout(this.discoveryTimer);
            }
            if (this.enrollTimer) {
                this.clearTimeout(this.enrollTimer);
            }
            if (this.ecoTimer) {
                this.clearTimeout(this.ecoTimer);
            }
            if (this.hoursTimer) {
                this.clearTimeout(this.hoursTimer);
            }
            if (this.verlaufTimer) {
                this.clearTimeout(this.verlaufTimer);
            }
            if (this.secTimer) {
                this.clearTimeout(this.secTimer);
            }
            if (this.uhrTimer) {
                this.clearTimeout(this.uhrTimer);
            }
            if (this.push) {
                await this.push.stop();
            }
            if (this.zeitdienst) {
                await this.zeitdienst.stop();
                this.zeitdienst = null;
                await this.setStateAsync('info.timeServer.running', { val: false, ack: true });
            }
            await this.setStateAsync('info.connection', { val: false, ack: true });
            for (const deviceId of Object.keys(this.devices || {})) {
                await this.setStateAsync(`${deviceId}.info.connected`, { val: false, ack: true });
                // Ohne Adapter wird nichts ausgefuehrt - die Karten sollen auch keine Knoepfe zeigen.
                await angebotLeeren(this, deviceId);
            }
        } catch {
            /* ignore */
        } finally {
            callback();
        }
    }
}

if (require.main !== module) {
    module.exports = options => new MieleLocal(options);
} else {
    new MieleLocal();
}
