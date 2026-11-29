# Testovací 3D Aréna ADM 1.0 (NPC Boti, Zbraně, Kolize a Hitboxy)

Interaktivní 3D testovací polygon přímo v **ADM Studiu 1.0**, ve kterém lze z pohledu první osoby (FPS) otestovat reálné chování binárních ADM modelů v herním běhu: pohyb a blokování koliderů prostředí, uchycení palné i chladné zbraně do ADM socketů ruky, sémantické animace NPC postav (včetně přechodu do zraněné chůze po zásahu) a přesnou detekci zásahů jednotlivých ADM hitboxů s výpočtem poškození.

## Potvrzená rozhodnutí a výchozí nastavení

> [!IMPORTANT]
> Níže uvedená rozhodnutí vycházejí z vašich odpovědí a tvoří závaznou specifikaci pro implementaci arény.

- **Kamera a ovládání (Potvrzeno)**: Pohled první osoby (**FPS**) se středovým zaměřovačem, pohybem `WASD` s kolizemi hráče vůči překážkám arény a zbraní drženou v pravém dolním výhledu kamery (s podporou uzamčení kurzoru `Pointer Lock` i plynulým záložním rozhlížením tažením myši v iframe náhledu).
- **Zbraňový arzenál a sockety (Potvrzeno)**: Přepínatelná **palná zbraň** (`weapon.firearm.v1` s animací závěru `bolt_shift`, volbou okamžitého paprsku *Hitscan Raycast* vs. fyzikálního *Balistického projektilu*) a **zbraň nablízko** (taktický obušek / čepel s objemovým průchodem kolideru čepele přes hitboxy při švihu). Zbraně jsou zároveň osazené přímo do ADM socketu ruky (`weapon.grip.right` / `ATT_Hand_R`) u ruky hráče i u vybraných NPC figurín pro vizuální ověření transformace socketů.
- **Chování NPC botů (Potvrzeno)**: Kombinace tří typů ADM figurín v aréně — **stojící kalibrační terč**, **chodící hlídka na trase** (`walk0` / `walk_swagger`) a **adaptivní bot**, který při poklesu zdraví pod prahovou hodnotu (nebo po zásahu nohy) plynule přejde do animace zraněné chůze (`lame` z `human_locomotion_injured.adm_anim`).
- **Diagnostika zásahů a poškození (Potvrzeno)**: Okamžité barevné zvýraznění zasaženého ADM hitboxu ve 3D prostoru, vyhodnocení zónových násobičů poškození (**hlava 2.5×**, **krk 1.5×**, **hrudník/trup 1.0×**, **končetiny 0.65×**), ukazatel HP nad NPC a živý inspekční log posledních zásahů (zasažený `hitbox.id`, `role`, tvar kolideru, vzdálenost, povrchový materiál a udělené poškození).
- **Výchozí model NPC a podpora vlastních modelů**: Jako výchozí NPC figurína se použije referenční model s plnou sadou 17 kapslových hitboxů a 20 socketů (`man.adm`), s možností jedním kliknutím přepnout NPC na aktuálně načtený ADM model studia (pokud model neobsahuje explicitní pole `hitboxes`, aréna automaticky vygeneruje záložní kapslové hitboxy z kostry `humanoid.vrm1` a jasně to označí v diagnostice).

---

## 1. Přehled a hlavní koncept

- **Co režim přináší**: Samostatnou záložku / pracovní režim **Aréna & Hitboxy** v horní navigaci ADM Studia 1.0, který promění statickou inspekci souboru v živý 3D sandbox s fyzikálními překážkami, pohyblivými NPC cíli a balistickou i kontaktní detekcí kolizí.
- **Cílový scénář použití**: Ověření, zda mají exportované `.adm` postavy a zbraně správně orientované sockety (`ADM_humanoid_sockets_v1`), zda kapslové/krabicové kolidery a hitboxy přesně kopírují deformovanou kostru během přehrávání `.adm_anim` či `.bvh` klipů a zda fyzikální povrchy (`physicalMaterials`) správně vrací odezvu při zásahu.
- **Hlavní přínos**: Okamžitá vizuální i číselná kontrola souhry čtyř pilířů ADM 1.0 v jediné scéně — **kostra + animace**, **hitboxy připojené na kosti**, **zbraňové sockety** a **statické kolidery prostředí**.

---

## 2. Uživatelský zážitek a vizuální návrh

### Klíčové uživatelské toky
1. **Vstup do arény**: Kliknutím na **Aréna & Hitboxy** v horní liště se otevře taktická zkušební hala s kalibrovanou metrovou mřížkou, krycími bloky z různých fyzikálních materiálů (beton, ocel, balistické sklo, dřevo) a 4–5 NPC figurínami v různých vzdálenostech a pohybových režimech.
2. **FPS pohyb a střelba / útok nablízko**:
   - Kliknutí do 3D scény uzamkne pohled do FPS režimu se středovým zaměřovačem (`WASD` pohyb s klouzavou kolizí o stěny a překážky, `Shift` zrychlení, `Mezerník` výskok, `ESC` uvolnění kurzoru pro klikání v HUD panelu).
   - `Levé tlačítko myši` vystřelí z palné zbraně (s animací zpětného rázu a posunu závěru `weapon.bolt` + výšlehem z uzlu `weapon.muzzle`) nebo provede švih chladnou zbraní; klávesy `1` / `2` / `3` (nebo přepínač v doku) mění režim: **1 — Palná (Raycast)**, **2 — Palná (Balistický projektil s gravitací)**, **3 — Chladná zbraň nablízko (Sweep kolize)**.
3. **Sledování odezvy NPC a hitboxů**:
   - Zásah do krytu vykreslí bod dopadu, normálu odrazu a štítek zasaženého `physicalMaterial`.
   - Zásah do NPC rozsvítí konkrétní 3D tvar zasaženého hitboxu (červeně kritický zásah hlavy, jantarově tělo, azurově končetina), zobrazí plovoucí hodnotu poškození + násobič, odečte HP bota a při poklesu HP pod 50 % (nebo zásahu dolní končetiny) plynule přepne chodícího bota z klipu `walk0` na kulhavou chůzi `lame`.
   - Při HP = 0 přejde NPC do stavu vyřazení s odpočtem automatického (nebo ručního `R`) obnovení do plného zdraví.
4. **Živá diagnostika a přepínače v responzivním spodním doku**:
   - Možnost zapnout/vypnout viditelnost drátěných tvarů všech koliderů a hitboxů (`Kolidery prostředí`, `Hitboxy NPC`, `Sockety a osy zbraně`, `Stopy paprsků a trajektorií`), měnit model NPC, rychlost animací botů nebo resetovat arénu — plně responzivně i na rozlišeních menších než FullHD.

### Vizuální identita a rozvržení (dle 3D Spatial & Anti-Slop zásad)
- **Estetický směr**: Čistá krytá balistická a kinematická laboratoř — přehledná metrová mřížka na podlaze, matné architektonické překážky s odlišenou drsností povrchů (`roughness` / `metalness`) a tříbodovým osvětlením doplněným o `RoomEnvironment` odrazy na kovovém závěru zbraně.
- **Barevná disciplína (60-30-10)**:
  - *60 % neutrální scéna*: Tmavě břidlicová hala a grafitové zkušební bloky (`#0B0F17` / `#1E293B`), aby drátěné obrysy hitboxů a trajektorie střel měly maximální čitelnost.
  - *30 % konstrukční plochy HUDu*: Pevné vysoce kontrastní panely (`#111827` s tenkým okrajem `border-slate-800`, **bez `backdrop-blur`** nad aktivním WebGL plátnem pro maximální plynulost).
  - *10 % sémantické akcenty*: Azurová (`#38BDF8`) pro aktivní zbraň a trajektorie, smaragdová (`#34D399`) pro platné sockety a zdraví, jantarová/červená (`#F59E0B` / `#EF4444`) pro zásahy a kritické zóny.
- **Responzivní neinvazivní HUD**:
  - Střed obrazovky zůstává zcela volný pro FPS zaměřovač a výhled na NPC.
  - Kompaktní **Log zásahů a stav zbraně** v pravém horním rohu s omezenou šířkou a tabulkovými číslicemi (`font-mono tabular-nums`), zatímco veškeré přepínače arény jsou sjednocené ve sbalitelném spodním doku (`Klávesa H`).

---

## 3. Klíčová produktová a technická rozhodnutí

- **Rozhodnutí 1: Duální ovládání FPS kamery (Pointer Lock + Drag-to-Look záloha)**
  - *Zvolený přístup*: Primárně standardní FPS uzamčení myši (`requestPointerLock`) po kliknutí do plátna + okamžitá záloha rozhlížení pravým tlačítkem / přepínačem a střelby kliknutím, pokud prohlížeč v iframe uzamčení kurzoru omezí nebo jej uživatel uvolní klávesou `ESC`.
  - *Proč*: Zajišťuje autentický FPS pocit ze střelby a pohybu a současně garantuje 100% funkčnost ve všech režimech okna i menších náhledech.

- **Rozhodnutí 2: Přesná analytická kolize vůči ADM tvarům (`CAPSULE`, `BOX`, `SPHERE`) v prostoru kostí**
  - *Zvolený přístup*: Každý snímek se aktualizuje světová matice cílové kosti (`boneNode`) každého NPC a provádí se přesný matematický průsečík paprsku/úsečky projektilu (a kapsle čepele u zbraně nablízko) přímo s definovaným ADM tvarem (`CAPSULE`, `BOX`, `SPHERE`) v jeho lokálním souřadném systému.
  - *Proč*: Na rozdíl od přibližných obalových kvádrů (AABB) věrně testuje skutečnou specifikaci ADM 1.0 — když NPC během chůze zvedne ruku nebo zakulhá, jeho kapslový hitbox předloktí či stehna se pohne přesně s kostí.

- **Rozhodnutí 3: Trojí režim testování zbraní (Hitscan, Balistický projektil, Melee Sweep)**
  - *Zvolený přístup*:
    1. *Hitscan Raycast*: Okamžitý paprsek ze středu FPS kamery (s vizuální stopou od `weapon.muzzle`) pro chirurgicky přesné testování jednotlivých hitboxů hlavy, krku a prstů/končetin.
    2. *Balistický projektil*: Spojitá simulace letící střely po parabolické dráze (sub-step úsečkový test mezi snímky `t` a `t + dt`, aby rychlý projektil nikdy neproletěl tenkým koliderem bez detekce).
    3. *Zbraň nablízko (Melee Sweep)*: Během švihu zbraně uchycené v socketu ruky se vzorkuje objem kolideru čepele mezi po sobě jdoucími snímky a vyhodnocuje průnik s kapslovými hitboxy NPC i kolidery překážek.
  - *Proč*: Pokrývá kompletní spektrum herních kolizních úloh na jediném místě.

---

## 4. Technická architektura a datový model

### Architektura a tok dat v aréně

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                         ADM Studio 1.0 — Hlavní Okno                         │
│   [ 3D Scéna ]  [ Aréna & Hitboxy ]  [ Materiály & Rig ]  [ Chunks ]  [...]  │
└───────────────────────────────────────┬──────────────────────────────────────┘
                                        │
                                        ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                        3D Testovací Aréna (FPS Engine)                       │
│                                                                              │
│  ┌─────────────────────────┐    ┌─────────────────────────┐                  │
│  │  Správce Hráče & Zbraní │    │    Správce NPC Botů     │                  │
│  │  • FPS kamera + pohyb   │    │  • Stojící terč         │                  │
│  │  • Kolize hráče s krytem│    │  • Hlídka na trase      │                  │
│  │  • Socket zbraně u ruky │    │  • Přechod walk0 → lame │                  │
│  │  • Závěr (bolt_shift)   │    │  • Socket zbraně v ruce │                  │
│  └────────────┬────────────┘    └────────────┬────────────┘                  │
│               │                              │                               │
│               ▼                              ▼                               │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │             Analytické Jádro Kolizí & ADM Hitboxů (60 Hz)              │  │
│  │  • Kolidery arény (BOX / CAPSULE + physicalMaterials)                  │  │
│  │  • Transformace ADM hitboxů podle živých světových matic kostí NPC     │  │
│  │  • Testy: Paprsek (Hitscan) │ Úsečka s gravitací │ Objem švihu nablízko│  │
│  └────────────────────────────────────┬───────────────────────────────────┘  │
│                                       │                                      │
│                                       ▼                                      │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │            Responzivní HUD Arény & Sbalitelný Spodní Dok (H)           │  │
│  │  • Středový FPS zaměřovač + indikátor zásahu (Hitmarker)               │  │
│  │  • Log zásahů (Hitbox ID, Role kosti, Násobič, Poškození, Materiál)    │  │
│  │  • Přepínače zbraní (1/2/3), viditelnosti koliderů, NPC modelu a Reset │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────────────┘
```

### Datový model klíčových entit
- **Hráč a aktivní zbraň (`ArenaPlayerState`)**: Pozice a rychlost kapsle hráče v metrech, úhly pohledu `yaw`/`pitch`, vybraný slot zbraně (`firearm_hitscan` | `firearm_projectile` | `melee_baton`), stav animace závěru (`bolt_shift`) a zpětného rázu.
- **NPC Figurína (`ArenaNpcInstance`)**: Jedinečné ID, reference na klonovanou kostru a síť ADM modelu, role chování (`STATIC_DUMMY` | `PATROL_WALKER` | `INJURY_TRANSITION`), aktuální/maximální HP, aktivní klip (`idle` | `walk0` | `walk_swagger` | `lame`), váha prolnutí animací, seznam živých ADM hitboxů napojených na uzly kostí a časovač zvýraznění naposledy zasaženého hitboxu.
- **Záznam zásahu (`ArenaHitEvent`)**: Časové razítko, režim zbraně, typ cíle (`NPC_HITBOX` vs. `ARENA_COLLIDER`), identifikátor zasaženého hitboxu (`head`, `chest`, `leftLowerLeg`…), sémantická role kosti, tvar kolideru, fyzikální materiál povrchu, vzdálenost v metrech, zónový násobič a výsledné poškození.

### Mapování interakcí na stavové přechody
- **Přepnutí zbraně (`1` / `2` / `3` nebo tlačítko v doku)** → aktualizuje viditelný ADM model v socketu ruky hráče (`weapon.firearm.v1` vs. chladná zbraň), upraví tvar zaměřovače a přepne kolizní vyhodnocovač při stisku spouště.
- **Výstřel / Švih (`LMB` nebo `F` při odemčeném kurzoru)** → spustí animaci posuvu závěru (`bolt_shift`) nebo oblouk švihu ruky, provede kolizní test vůči stěnám arény a všem živým hitboxům NPC (seřazeným podle vzdálenosti, aby kryt skutečně blokoval střelbu za stěnou), uloží záznam do logu zásahů a rozsvítí zasažený 3D tvar.
- **Pokles HP nebo zásah nohy u chodícího NPC** → okamžitě přepne stav bota na zraněný pohyb a plynule přejde z normální chůze (`walk0`) na kulhání (`lame`) se sníženou rychlostí přesunu po trase.
- **Přepínače vrstev a Reset arény (`R` nebo tlačítko v doku)** → v reálném čase přepíná viditelnost drátěných koliderů prostředí, kapslových hitboxů NPC, os socketů (`ADM_humanoid_sockets_v1`) a stop projektilů, případně obnoví plné zdraví a výchozí pozice všech botů.
