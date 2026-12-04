# Datenpunkt-Referenz — ioBroker.miele-local

Objektbaum pro Gerät: `miele-local.0.<Seriennummer>.…`. Deutsche Namen erscheinen, wenn die
Checkbox „Datenpunkt-Namen auf Deutsch" aktiv ist (Standard). Enum-Felder gibt es doppelt:
`*Text` (Klartext) und der reine Rohwert.

## info (statisch, aus `/Ident`)

| Datenpunkt | Deutscher Name | Typ | Bedeutung |
|---|---|---|---|
| `info.techType` | Gerätetyp (Technik) | string | Modellkürzel, z. B. WCR860, G5840, H2469BP |
| `info.fabNumber` | Seriennummer | string | Fabrikationsnummer |
| `info.matNumber` | Materialnummer | string | Miele-Materialnummer |
| `info.deviceType` | Gerätetyp | number | numerischer Gerätetyp (1=Waschm., 7=Spülm., 12=Backofen …) |
| `info.xkmType` | Kommunikationsmodul-Typ | string | WLAN-Modul, z. B. EK037/EK057 |
| `info.xkmVersion` | Kommunikationsmodul-Firmware | string | Firmware des Moduls |
| `info.localControl` | Lokale Steuerung (ja/nein) | string | aus `xkmType` abgeleitet: `no` = read-only EK057, `yes` = EK057S, `unknown` = sonst; sagt der Modultyp nichts, auch `no` nach einem vollständigen Leaf-Scan ohne eine einzige Antwort (mind. eine bestätigte 404-Absage) |
| `info.protocolVersion` | Protokollversion | number | DOP2/Protokollversion |

## state (live, aus `/State`)

| Datenpunkt | Deutscher Name | Typ | Einheit | Bedeutung |
|---|---|---|---|---|
| `state.statusText` / `state.status` | Status | string/number | | off/on/in_use/pause/program_ended/failure/service … |
| `state.programTypeText` / `state.programType` | Programmart | string/number | | Programmart (Enum) |
| `state.programText` / `state.programId` | Programmbezeichnung | string/number | | laufendes Programm (Klartext je Gerätetyp) |
| `state.programPhaseText` / `state.programPhase` | Programmphase | string/number | | Phase (z. B. Vorwäsche, Hauptwäsche, Spülen) |
| `state.remainingMinutes` | Restzeit | number | min | verbleibende Zeit; zählt das Gerät sie im Betrieb nicht weiter, rechnet der Adapter sie hoch (siehe `remainingEstimated`) |
| `state.remainingEstimated` | Restzeit vom Adapter geschätzt | boolean | | `true`, solange Rest-/verstrichene Zeit, Ende und Fortschritt hochgerechnet sind: Status 5, erstes Wertepaar des Laufs mit Restzeit > 0 und verstrichener Zeit 0, ≥ 3 min Betrieb und ≥ 2 weitere Abfragen unverändert. Pause hält an, Ende/Aus oder neue Gerätewerte beenden es; bei abgelaufener Schätzung Ende = jetzt (`lib/restzeit.js`) |
| `state.progress` | Programmfortschritt | number | % | seit 0.5.0: verstrichen / (verstrichen + Rest), nur bei Status 5/6, sonst 0 |
| `state.elapsedMinutes` | Verstrichene Zeit | number | min | seit Programmstart |
| `state.startInMinutes` | Startvorwahl | number | min | verbleibende Startverzögerung |
| `state.temperature` / `…Zone2` / `…Zone3` | Temperatur | number | °C | Ist-Temperatur je Zone (null = n/v) |
| `state.targetTemperature` / `…Zone2` / `…Zone3` | Zieltemperatur | number | °C | Soll-Temperatur je Zone |
| `state.signalDoor` | Tür offen | boolean | | Türsignal |
| `state.signalInfo` | Info-Signal | boolean | | Info-Signal aktiv. Bei einer EK057S-Spülmaschine (G7766) steht `true` für eine leere PowerDisk; nach dem Austausch wieder `false` (Issue #25) |
| `state.signalFailure` | Störungssignal | boolean | | Störung/Fehler aktiv |
| `state.mobileStart` | MobileStart verfügbar | boolean | | MobileStart am Gerät freigegeben (RemoteEnable[2]) |
| `state.fullRemoteControl` | Fernsteuerung freigegeben | boolean | | Fernsteuerung im Gerätemenü an (RemoteEnable[0] ohne Bit 3) |
| `state.smartGrid` | SmartGrid aktiv | boolean | | nur Waschen/Trocknen (RemoteEnable[1]) |
| `state.remoteEnableRaw` | Fernsteuer-Freigabe (Rohwert) | string | | RemoteEnable-Array (Rohwert) |
| `state.light` | Licht | boolean | | Beleuchtung an |
| `state.spinningSpeed` | Schleuderdrehzahl | number | rpm | nur Waschmaschine |
| `state.dryingStepText` / `state.dryingStep` | Trockenstufe | string/number | | nur Trockner |
| `state.processAction` | Prozess-Aktion | number | | interner Zustand |
| `state.deviceAction` | Geräte-Aktion | number | | interner Zustand |
| `state.standbyState` | Standby-Zustand | number | | Standby-Code |
| `state.syncState` | Sync-Zustand | number | | Synchronisationscode |
| `state.internalState` | Interner Zustand | number | | interner Code |

## eco (EcoFeedback, aus DOP2 2/6195 — nur wo verfügbar, bisher Waschmaschine)

| Datenpunkt | Deutscher Name | Typ | Einheit | Bedeutung |
|---|---|---|---|---|
| `eco.energy` | Heizenergie (Vorgabe bei 230 V) | number | kWh | Feld #25 ÷ 1000 – geplante Heizenergie der Hauptwäsche, keine Messung; bei Geräten ohne 2/6195 (Spülmaschine) Differenz der Lebenszähler 2/1585 Feld 6.5 über das Programm |
| `eco.energyWh` | Heizenergie in Wh (Vorgabe bei 230 V, keine Messung) | number | Wh | Rohwert Feld #25 |
| `eco.water` | Wasserverbrauch | number | l | laufendes bzw. letztes Programm (Feld #21 ÷ 200; ohne 2/6195 Differenz von 2/1585 Feld 6.6) |

## control (nur bei aktivierter Steuerung — beschreibbar)

Erfordert „MobileStart/Fernsteuerung" am Gerät. Auslösen durch Setzen auf `true` (danach
setzt der Adapter automatisch zurück).

| Datenpunkt | Deutscher Name | Opcode | Bedeutung |
|---|---|---|---|
| `control.start` | Programm starten | 0x01 | Programm/Vorwahl starten |
| `control.stop` | Programm stoppen | 0x37 | Programm abbrechen |
| `control.pause` | Programm pausieren | 0x03 | pausieren |
| `control.powerOn` | Einschalten | 2/1586 = 4, Rückfall 0x10 | Gerät einschalten (seit 0.4.3 wie die App, siehe DOP2-Protokoll.md) |
| `control.powerOff` | Ausschalten | 2/1586 = 1, Rückfall 0x13 | Gerät ausschalten |
| `control.lightOn` | Licht an | 0x0d | Beleuchtung ein |
| `control.lightOff` | Licht aus | 0x0e | Beleuchtung aus |
| `control.canPowerOn` … `canStop` | Einschalten/Ausschalten/Start/Pause/Stopp möglich | – | seit 0.5.0, nur lesen: Befehl im jetzigen Zustand sinnvoll und vom Gerät unterstützt (lib/geraetemanager.js `angebot`); die Gerätekarten blenden ihre Knöpfe damit live ein und aus |

## info (Instanz-weit)

| Datenpunkt | Bedeutung |
|---|---|
| `info.connection` | true, wenn mindestens ein Gerät erreichbar |
| `info.discoveredDevices` | JSON der (per mDNS) gefundenen Geräte |
