# Geocoding

The Geocoding page turns a historical place name on a Location entity into
coordinates, using the HGA-Engine — a stateless HTTP service that queries 16
gazetteers and returns ranked coordinate suggestions with full provenance. The
browser reaches the engine through the InkVisitor API's `/geocoding` proxy, which
holds the engine address and key.

This file records what the page stores and the decisions behind it. The engine's
own API reference lives in its repository; nothing here restates it.

## How a coordinate is stored

The geometry is a metaproperty on the Location entity, not a field on
`ILocationData`. One prop carries it, and the accuracy is that prop's
subproperty:

| level | prop type | prop value | example |
|-------|-----------|------------|---------|
| first | Concept `geo:geometry` | Value entity | `{"type":"Point","coordinates":[17.033,51.107]}` |
| second, under the geometry | Concept `geo:accuracy` | Concept | `geo-accuracy:precise` |

Locations written before the accuracy moved under the geometry carry it as a
second first-level prop beside the geometry. The page reads either shape, prefers
the one under the geometry where both are there, and writes only the nested one,
removing the prop beside it; `nestGeocodingAccuracyJob` moves the rest in one go
and lists the Locations it will not touch (an accuracy with no geometry, several of
either, two accuracies that disagree, or an accuracy prop whose children have
children, which moved down a level would sit on a fourth that nothing shows). A job
writes a Location only if its props are still what the job read, because it reads
them all at once and a researcher can save one while it runs; one saved in between
is listed and left. A database still holding coordinates as `geo:x` and `geo:y` has
no geometry props yet, so `migrateGeocodingGeometryJob` runs first.

What reads the accuracy as a first-level prop stops finding it once it is nested.
The Explorer's "has prop" edges and the validation rules of the property kind look
at first-level props only, so a saved query or a rule that expects the accuracy
there no longer matches and has to be rewritten. Both jobs run on RethinkDB and on
PostgreSQL, under the same name in the job menu of the interactive app: what they
decide is written once, and each database has its own reads and the guarded write
(`packages/database/scripts/jobs/geocoding-rows.ts`). `migrateGeocodingGeometryJob`
is for RethinkDB only, so a database still on `geo:x` and `geo:y` runs it before
`migrate`. The server keeps an entity for up to a minute, so a Location read
straight after a job can still show the earlier shape.

The Value's label is one GeoJSON geometry — `Point`, `MultiPoint`, `LineString`,
`MultiLineString`, `Polygon` or `MultiPolygon` — with positions as
`[longitude, latitude]`, rounded to six decimals. A Location holds exactly one
geometry; several shapes of one kind are stored as the matching `Multi*` type and
a mix of kinds is refused. Each geometry gets its own Value entity, never shared
between two Locations, because editing a shared Value would silently move both
places. Writing the same geometry again keeps the Value the Location already
carries.

Wherever a single point is needed — a list row, a map mark, "show on map" — a
`Point` stands for itself and any other geometry stands for the centre of its
bounding box.

Accuracy is one of the project's accuracies: Concepts an owner lists, in order,
in Global geocoding, each offered as its Concept's tag on one line, under a
heading that is the tag of the Concept assigned for localisation accuracy (the
one the accuracy is recorded under). The location type menus are headed by the
Classification relation (CLA) the location type is recorded as. It is chosen by the researcher when accepting a suggestion. Two entries
of the list are marked, one for a suggestion whose sources agree on the spot and
one for a suggestion whose sources are scattered; a card's main button, quick
geocode and the batch take the marked one, read from how closely the sources
agree on the place, not from the engine's own numbers. The engine neither sends
nor receives an accuracy.

A Location whose accuracy is a Concept the list does not hold stays geocoded and
reads as that Concept, flagged "not in the accuracy list"; a write only puts a
Concept from the list. Settings saved before the list existed read their four
accuracy Concepts (precise, approximate, region, unknown) as the list, in that
order, with precise marked for agreeing sources and approximate for scattered
ones, until an owner saves the table.

Type is drawn from a fixed dictionary matching the engine's normalised place-type
vocabulary. When the engine returns a type with no corresponding Concept
configured, the page warns and refuses rather than inventing one — a controlled
vocabulary that grows from external input is not controlled.

A Location counts as **geocoded** when it has a `geo:geometry` prop with a
`geo:accuracy` subproperty and the geometry's value resolves to an entity whose label is a valid
GeoJSON geometry. A prop pointing at a Value that was deleted, or at a Value whose
label is blank, not JSON, out of range or an open ring, does not count — a
geometry that cannot be read is not a geometry. One
Location in the converted set, `diocesis Tudensis`, is exactly that shape.

The location type is not a prop. A Location has a location type by being the subject of a
Classification relation to the location type's Concept, and a Location without one is
still geocoded: the location type says what the place is, not where.

None of these Concept identities is hardcoded. Which Concept plays which role is
configuration, so a deployment whose data uses different Concepts points the
settings at them instead of migrating.

## Where the source of a coordinate is recorded

The gazetteer that produced a coordinate is recorded twice, for two readers. A
reference is one Resource entity per gazetteer, reused across every Location, plus
a Value entity holding that gazetteer's own identifier for the record.
`IResourceData` already carries `partValueBaseURL`, so the base URL plus the value
label reconstructs the deep link without storing a second URL. The licences of
several gazetteers require them to be credited for what is taken from them, so
the gazetteer is also named on the coordinate itself: a subproperty of the
geometry prop, typed with the epistemic source Concept and valued with the
gazetteer's Resource, once per gazetteer however many of its records matched. It
is where someone reading the coordinate in Detail finds who it came from; the
reference is where the record is. The Explorer's "has prop" edges read first-level
props only, so a query cannot ask for the source.

The Concept is the `epistemicSource` role of the global settings. Where it is not
assigned the sources are recorded as references alone. A coordinate written by a
click on the map or drawn by hand names none and changes no reference, since no
gazetteer supplied it and it says nothing about which ones agree with it. A write
from an engine suggestion — a card, quick geocode, the batch — replaces the
references to the project's gazetteer Resources, and the gazetteers named under
the geometry, with the ones that suggestion cites; the record-id Values of the
references it removes are deleted like a replaced geometry's, through the checked
delete. References to any other Resource stay.
`addGeocodingSourcesJob` names the gazetteers of Locations written before, from
the references they carry. A reference does not say which coordinate it supplied,
so the job credits a gazetteer only when the Value holding its record id was
created within five minutes of the Value holding the current geometry, which is
how one accepted suggestion writes them; a reference added by hand later, or left
behind when the coordinate was moved, is not credited, and a Location whose Values
carry no creation time is left alone.

A suggestion groups every record the engine found within its grouping radius (7.5 km
for a church, 150 km for a region), and its coordinate is one of those records' own,
`matches[representativeIndex]`: never a point between them. Which record is chosen
is the engine's rule; Global geocoding can send another (place first, agreement,
best score, medoid, densest), and sends none by default, leaving the engine's own,
`place-first` since engine 0.7.0. The choice names each rule in a word or two, with
a sentence beside it saying what the rule chosen picks. "Guide: which rule suits your
project?" below it opens, closed by default, a guide set apart as a tinted panel: it
asks what the project geocodes most and switches between four cases —
buildings in towns, towns and villages, regions named after a town, deserted
villages — each one suggestion, drawn once per rule on a small map with the page's own
marks and a km scale, the record each rule picks ringed and marked as finding the
place or not, with the rules that find it and those that miss it listed above.
Choosing between suggestions is the researcher's, so every case is one suggestion:
its records lie within the grouping radius. No rule finds the place in every case,
and best score in none: it follows the best-matched name wherever it lies, and where
TGN and Wikidata score the same the engine settles the tie by record id, which hands
it to TGN, whose point is often minute-rounded or a former province's (the towns
case). A table says per rule how often it found the place in the engine's tests —
the first read's pooled rates, and place first against agreement, measured later —
and which projects should choose it and which should not, naming the cases; how each
rule picks, with the grouping radius and τ, sits in a footnote, closed. Each record's score is the
one engine 0.8.0 gives its gazetteer's weight, confidence and match type, and a test
works every pick out again with the engine's definitions, point precisions and tie
order, checks each match type is one its gazetteer returns and that no pick rests on
equal scores other than TGN's and Wikidata's, whose id forms fix their order, so
moving a record that changes a pick fails it; a change to the engine's rules does not. A
record at the edge of the group did not say the place is where the coordinate is, so
a gazetteer is cited only where one of its records lies within the citing distance
of the written coordinate. The distance is set per gazetteer location type in Global
geocoding ("Suggestions: coordinate and citing"), and the one applied is that of the type the engine
resolved the search to — the largest of several, the "none, or any" row for none —
the same type that set the grouping radius, so it is known as soon as the
suggestions arrive. The defaults are half the engine's τ per type: 1.5 km for a
religious house or an archaeological site, 5 km for a settlement, 30 km for a
region. The record the coordinate is taken from is always cited; every other
gazetteer is cited with its best-matched record within the distance, the nearer of
two; one with none within is not cited. A card draws its records with the
coordinate's own first and the rest nearest first, and dims the ones too far to be
cited.

The panel lists the name forms the engine searched, during the run and after it,
and marks "around it" each form engine 0.8.0 judged to name a larger place around
the one sought: Kutná Hora, searched for Kloster Sedletz. Under the engine's
default rule the records found by such a form give the coordinate only where
nothing else was found, which is why the coordinate can lie away from them.

`llm-coords` is not a gazetteer but the language model's own coordinate guess, has
no record to point at, and is never cited. All fifteen real sources always publish
an identifier.

So there are **fifteen Resource entities, not sixteen**. The engine queries 16
suggesters; only 15 of them are gazetteers.

Ten of the sixteen build their record URL as a prefix plus the identifier, so
`partValueBaseURL` reconstructs it exactly. `whg` and `chgis` put the identifier
in the middle of theirs, and `hgis-indias`, `sedac-india`, `wikipedia` and
`llm-coords` publish no record URL at all. Those six get a Resource with no base
URL: the reference still records which source claimed what, which is the point,
and only the convenience link is lost.

## Settings

Two levels. The project-wide half is one row in the `settings` table under a
single `geocoding` key, not a settings group: `GET /settings/:key` is seeded
readable by every role, while `GET /settings/group/:groupkey` has no seeded
permission at all and a deny-all row has already been persisted for it — so a
group would be unreadable by everyone but an owner. The whole object is read and
written together in any case.

The **global** modal is owner-only, alongside Global validations, and holds
the Concept and Resource assignments and the location type dictionary. The query
context — region, period, language, gazetteer location type — is edited on the Suggestions
panel rather than in a modal, beside the answer it produced; the **page** modal
holds the working preferences around it.

The **global** modal is reached from the menu's tools section beside Global
validations. It assigns the geometry, accuracy and epistemic source roles, the project's
accuracies, the project's own location types and fifteen gazetteer Resources. Each
field selects an existing entity or creates one, so a fresh deployment needs no
seeding job — and the ten gazetteers whose record URL ends with the identifier
have their base URL prefilled from the engine's own builders.

The **page** modal, on the geocoding page itself, holds the preferences that are
about how this researcher works rather than about a place: running the engine on
selection, the accuracy a map click's menu marks first, what a quick geocode may accept, and
which language model the engine may use.

The split is not about trust. Creating an entity here follows the same rules as
everywhere else in the application — `POST /entities` is open to every role, and
nothing in this feature narrows that. What is owner-only is deciding *which*
Concept means `geo:geometry`, because that decision is what "geocoded" means. Were a
user able to override it, the same Location would read as geocoded for one person
and not for another, the counts would disagree, and the ungeocoded filter would
show two different lists to two people looking at one corpus.

The engine's address is **not** a setting. It is a server environment variable
(`HGA_ENGINE_URL`), read by the proxy, because it is deployment infrastructure
rather than project configuration, and because a settable address would let
anyone point the page at a host of their choosing and post research data to it.

The Resource rows are driven by the engine's own `GET /suggesters` list, so the
modal shows one row per gazetteer slug rather than asking anyone to type it.

Until the roles are assigned, the page still lists and filters Locations and
still writes a coordinate from a map click; only engine-driven geocoding is
disabled, with a message naming what is missing.

## The query context, and what each field weighs

Four fields, on the Suggestions panel rather than in a modal: they decide which
gazetteers the engine asks and how harshly it judges what comes back, so they are
the question and not a preference, and the moment they need changing is while a
wrong answer is on screen.

Each of the four carries its own **weight** beside it, because the engine scores
a source's relevance as one weighted mean over exactly these four dimensions.
The engine's own defaults are `region: 2`, `period: 1`, `language: 1`,
`placeType: 1` — region counts double because it is the only dimension
*measured*, from the source's own records binned into a 1° grid at startup, where
the other three are claims a source makes about itself. A dimension weighted to
**zero** leaves the score *and* loses its veto: region and period otherwise skip
an out-of-scope source outright, and a dimension weighted to nothing that went on
deciding which sources ran would be a filter nobody asked for. Zeroing region
therefore lets every gazetteer run on every request, which is slower — that is
the trade being asked for. Language and gazetteer location type never skip a source either
way; they only lift one.

**The slider is not the engine's own number.** The four dimensions do not share
a default, so a slider showing `2` on region and `1` on the other three would
have its neutral point in a different place on every row and a column of four
would say nothing when read down. The slider runs 0 to 10 with the middle at
whatever *that* dimension's default is: 5 on region means 2, 5 on period means
1, 10 means double, 0 means off. The engine's number is on the tooltip, where it
is wanted once. `weightToStep`/`stepToWeight` round-trip exactly, so a slider
dragged away and put back sends nothing.

The weights are part of the engine's cache key, so they are sent only where one
has been moved off its default: a request stating the defaults in full asks the
same question from a second cache entry. They also make an answer stale, exactly
as the fields do, which is why `queryContextChanged` compares them. The slider
reports every position it passes through, so the save waits 400 ms for the drag
to stop — a write per tick would put a dozen updates of one field in flight, and
each success refetches the user and re-seeds the context, so the reply that
landed last rather than the position released on would be the one that stuck.

Because the weights and the region veto both move the scores, **a score is not
comparable across two different contexts.** One measured `Breslau` query scored
0.705 under the defaults and 0.656 under region alone. Nothing on this page pins
anything to a score value.

**Every field holds a list.** Region, period, language and gazetteer location type each take
several values, and several mean *any of them*: a source keeps its best score
among the regions and is skipped only if it covers none of them, the periods are
scored on the union of their spans so overlapping ones count once, a source
matching any of the gazetteer location types scores in full, and the merge radius is the
largest among them. Language is the one list whose order matters — it is the
researcher's own statement of which is likelier. The engine (0.2.0) accepts these
four only as lists: a bare string, an empty list or a blank entry is 422, so an
unset field is left off the request and `listToSend` is the one place that is
decided. A period is chosen from the engine's named periods or typed as a year or a range
of years.

A context saved before a field took several carries one value on its own key
(`region`, `period`, `placeType`, `language`). `contextValues` reads the list and
falls back to that key, and `withListFields` turns every layer into lists *before*
the layers are merged — merged first, a researcher's own single value would sit
beside the project's list and lose to it. A write sets the list and blanks the
single key, because a cleared list would otherwise bring the old value back.

**A drawn region is one of the region values.** While a box is drawn the region
field shows it as a single chip, and the box is what is sent: the engine refuses
a box and named regions together. The names stay stored beneath it. Taking the
chip away drops the box and gives the names back; choosing a named region drops
the box and sets the names.

**The engine's `problems` are shown with the other notes on an answer.** An entry
it did not know (`unknown-criterion`) was dropped and the rest of its list still
applies; a reversed year range (`corrected-period`) was read the right way round.
Its own sentence is shown, since it names the value. They sit with the notes for
a request answered without its language-model stages, and are made by the same
function.

The engine's two budget codes carry no field or value and are switched on by
`code`, not read as a sentence. `llm-budget-spent` (the day's language-model
allowance is used up) is told as a degradation, once, in place of the two notes it
would otherwise duplicate — no name variants, no context rating — because the
answer is real and weaker; `llm-budget-low` skipped nothing and is not shown.

**What the engine refuses for size** (HTTP 422): a name over 200 characters, more
than ten entries in a context list, an entry over 100 characters, more than 50
disabled sources. The context pickers stop at ten with a sentence, the request
builder holds an older saved list to ten, and a name over 200 characters is refused
before any request with a sentence saying so (`engineLimits.ts`).

**A production engine guards its request list.** The progress stream is opened for
one request (`/state/stream?requestId=`), which the proxy forwards as-is. The
engine's list of recent requests needs its admin token, which neither the browser
nor the proxy holds, so the activity screen lists the requests this browser sent instead: the
latest fifty, kept in `localStorage` by `requestLog.ts`, finished or failed, never
those of other browsers and never sent anywhere.
The engine address and key are server environment variables (`HGA_ENGINE_URL`,
`HGA_ENGINE_API_KEY`). The proxy forwards exactly the routes this page uses,
attaches the key as a bearer token and sets `clientId`; a key the engine refuses
surfaces as a 502 whose message names the server setting.

### What the weights actually do, measured

Ten runs against the live engine, one query asked repeatedly with only
`contextWeights` changed. Every run is cold — the weights are part of the cache
key — so the differences are the weights and nothing else.

**The vetoes lift exactly as the engine documents.** On `Breslau` /
`silesia` / `1200-1400` / `de` / `settlement`:

| weights | sources asked | what was skipped |
|---|---|---|
| `2/1/1/1` (defaults) | 10 of 16 | 5 on region, 1 on period |
| `2/0/0/0` region only | 11 | 5 on region — the period veto is gone, so Pleiades runs |
| `0/1/1/1` region off | 13 | 3, all on period — CHGIS, Syriaca and native-land now run |
| `0/0/0/0` everything off | 16 | nothing |

Zeroing region really does let every gazetteer run, and the skip *reasons*
change with it: `hgis-indias` moves from "region silesia outside coverage" to
"period 1200–1400 outside coverage" as the operative veto shifts.

**The scores move a lot and the order below the top moves more.** `Breslau`
under the defaults scores 0.7571 and its runners-up are a diocese and two
American Breslaus; under `4/1/1/1` it scores **0.5979** and the runners-up are
Oleśnica, Boguszów-Gorce, Chojnów and Opole — Silesian towns promoted over
places called Breslau in Nebraska and Texas. That is the region weight doing
what it says.

It is also why the colour ramp is measured against the best answer in the same
response rather than on a fixed scale. A score orders answers within one query
and means nothing between two — the engine asks a different set of sources per
query, so the denominator moves, and the weights move it further. On a fixed
scale that same correct Breslau paints at 94% of the ramp under the defaults and
71% with region doubled: the right answer going visibly pale because a slider
moved. The share is a ratio to the leader, which is the engine's own unit —
`margin` is `(top − second) / top`, so a runner-up's share is exactly
`1 − margin`. What that gives up is a colour saying "this whole run is poor";
that is carried instead by the off-region mark, the band that reports no clear
winner, and the printed score.

**A weight can change whether a quick geocode will write at all.** This is the
consequence worth knowing. `Frankfurt` / `1200-1400` / `de` / `settlement`:

| region | top | second | clear winner? |
|---|---|---|---|
| none | Frankfurt am Main 0.6427 | Frankfurt an der Oder 0.5040 | yes — a quick geocode writes |
| `germany` | Frankfurt am Main 0.6205 | Frankfurt an der Oder 0.5888 | **no** — both are in Germany, so the region lifts them together |
| `germany`, region ×2 | Frankfurt am Main 0.6205 | Frankfurt an der Oder 0.5001 | still no |

Naming a region that contains *both* candidates makes the answer less decidable,
not more, and a run that wrote unattended before now refuses and asks for a
person. That is the correct refusal — there genuinely are two medieval German
Frankfurts — but it is not what a researcher expects from adding context, which
is why the refusal names the places it could not separate rather than counting
them. A refusal is read away from the answers it is about, in a toast or in a
batch report a hundred rows long, so the names have to travel with it. Where the
names collide the administrative path is put back: four answers for `Breslau`
are four identical words otherwise, and the path is the entire difference
between Pierce County Nebraska and Lavaca County Texas. Measured on the live
corpus: *"Aure (Møre og Romsdal, Norway) and Aure (Grand Est, France) are too
close to call"*, where the message used to read *"2 answers are within the
engine's own margin"*.

**The wrong region collapses everything.** `Frankfurt` under `silesia` returns
every answer marked off-region with scores of 0.06 and below, and a quick
geocode refuses on the off-region rule before the margin is even consulted.

**The region can be drawn.** The engine's region list does not cover everywhere,
so the map carries a control that arms a drag and turns the rectangle it produces
into `regionBbox`, `[minLon, minLat, maxLon, maxLat]`. The box stays drawn on the
map — dashed, under every mark, because it is a claim about where to look rather
than a boundary anyone surveyed — and the region picker gains a "custom region"
entry that is selected for as long as it is set. The control is highlighted while
a box is set, and the box's coordinates and the link that drops it appear only
while the pointer or keyboard focus is on the control — the highlight already
says a region is in force, and the numbers are wanted rarely enough that showing
them always costs more map than it saves.

`region` and `regionBbox` are **mutually exclusive**: the engine answers 422 to a
request carrying both rather than reconciling them. The page makes that refusal
unreachable rather than handling it — `regionToSend` yields nothing while a box
is in force — and keeps the named region stored underneath, so clearing the box
gives back whatever was named before. The other three refusals are checked in
`regionBox.ts` before the request is built: a drag that did not move, a drag
across the antimeridian, and coordinates off a wrapped world are all ordinary
gestures, and a rectangle nobody can see any more is the worst place to explain
one. The antimeridian check has to catch two shapes, not one: `boxFromDrag`
orders the corners, so a drag across the seam never arrives as a box whose west
edge is east of its east edge — it arrives as one running the long way round the
world, which the engine would accept and answer uselessly. A box wider than 180°
is refused for that reason; the widest region the engine names is about 77°.

The box persists as a personal default, like every other field on the panel —
reload the page and the rectangle is still there.

A drawn box is **weaker than a named region by construction**, and the panel says
so. A name is checked semantically against a source's declared ancestry; a box
carries no name, so geometry is all there is, and a rectangle that models an area
badly misleads the engine along its own corners — `europe`'s own box reaches into
Anatolia. Prefer a named region wherever one fits.

Measured, though, the penalty only appears where the rectangle is a poor model.
`Breslau` asked under `region: "silesia"` and asked again under a box holding
silesia's own bbox verbatim returned **the same answer, the same five scores to
four decimal places, the same order and the same ten sources**. The resolved
criteria differ exactly as they should — the named run carries `regionId` and a
box, the drawn run carries the box alone — so the mutual exclusion is doing its
work and costing nothing here. The caveat is real but it is about regions whose
rectangle lies, not about boxes as such.

The three refusals were confirmed against the live engine, and are the messages
the client-side checks exist to pre-empt:

- both fields: `send either region or regionBbox, not both — a named region already resolves to a box`
- zero area: `regionBbox has zero width or height`
- across the seam: `regionBbox crossing the antimeridian is not supported — split it into two requests`

## Which gazetteers the engine asks

Seventeen sources, and two places to switch one off: the global settings modal
sets it for the project, and *My geocoding preferences* sets it for one
researcher's own runs. A source switched off is never asked, so it costs nothing
and returns nothing — which is what makes this different from weighting a source
down. `sourceWeights` is what says "ask, but count it for less", and nothing on
this page sets that.

**The two layers union, where every other list field replaces.** A project
switching a source off is a statement about the corpus — it is not licensed for
this work, or it holds nothing this corpus is about — and that is not a
researcher's to overrule from their own preferences. So a personal list adds
refusals and cannot remove one; rows the project has settled are held down in
the personal modal and say who sets them, rather than silently refusing to move.
The personal modal is seeded with the project's entries taken back out, so
saving never copies a project decision into a personal list where it would
outlive the project changing its mind.

Switching one off makes an answer on screen stale, exactly as a context field
does: a source that was not asked cannot have contributed, and one switched back
on has not been asked yet.

**The project's list is one table with the resources.** In the global modal each
source is one row: its switch, the Resource entity a reference to it points at,
and the record URL. The footer's Save writes all of it; the list itself is
written only when it was changed from what the modal opened with, and after the
roles, because both rewrite the one settings row. The personal modal shows the
same table with the switch only.

**A row names the source; its card says what it covers, how long it takes and how
much it holds.** The rows of both tables carry the name and only what changes
whether the source can be switched on: the engine reporting it cannot answer, the
project having switched it off, `llm-coords` not being a gazetteer. The card opens
with what a researcher reads to decide whether to ask a source at all ("use only
what you need"): one line of time · geography · topic from the engine's
`info.scope`, then chips for how long it usually takes, whether it often fails and
how many records it holds.

The time is the engine's own measurement, `latency` on `GET /suggesters`: the
median and 95th percentile of the last runs that really reached the source
(cached answers and skipped sources never count). A local file is `local`. An
online service is `quick` under 1.5 s, `slow` from 4 s and `moderate` between, by
its median; the two thresholds are constants in `gazetteerFacts.ts`. A source that
failed or was cut off in a fifth or more of its runs also says `often fails`. The
figure is a typical wait and not a speed: it grows with the number of name forms
searched, and it includes any wait a source's own rate limit imposes (Nominatim
waits a second per form by its published policy), so the card says so. Until the
engine has five runs of a source on record, `latency` is null and the card shows no
speed, not a guess.

The count is `info.size.records`, marked `≈` when the engine says it is
approximate, and left out where nobody publishes one. An engine that publishes
none of these gets the first sentence of the source's description as its first
line, the rest of the description under "about", and, for a local file, the located
records it measured.

**A source is explained where it is chosen, and only there.** `GazetteerHover` gives
a source's name in the gazetteer table of both modals a mark and a card. Hovering
or focusing it shows what `GET /suggesters` says about the source, in three parts
with the one that decides first:
- whether it is local records or an online service, what it covers, the speed,
  failure and size chips, what it is good for (regions, periods, languages and
  gazetteer location types, written as words rather than slugs and codes) and its
  limitations;
- its terms of use: the licence as chips (commercial use allowed or not, credit
  required, share-alike), the credit wording and the licence note;
- its description, the figures behind the chips, how much the engine weighs it,
  the citation and the homepage.

The card stays open briefly after the pointer leaves so the homepage link can be
reached.

Beside a result — on a match tag, in the progress strip, in the map's place search
and in the quick-geocode notice — a source is its name in its colour and nothing
more. A card there would open over the answer being judged, as the mouse moves
through the suggestions, and hide the thing the researcher is looking at.

Where the engine has not been reached, or does not list the source, the settings
name is the bare name with no mark and no card: an empty card would claim the
engine said something. The catalogue is one request an hour shared by every card.

The table does not show the footprint column the engine measures of each source
(`footprint` on `GET /suggesters`: records held and the one-degree squares they
fall in). A pair like "12k · 262 cells" says nothing to act on, so it is
stated as a sentence on the card instead — "11,766 records, spread over 262
one-degree map squares" — and an online source says its size is not measured.

The list falls back to a static set of names when the engine is unreachable, and
a source the engine has grown that the static list has never heard of is
appended rather than dropped — a screen that silently omitted one would offer no
way to switch it off.

## Counting what the list holds

The Locations panel's figures are its coordinate filter: `to do`, `done`,
`unreadable` and `all`, each carrying how many rows that segment would show under
everything else in force. Choosing `precise` moves all four together — `to do 0 ·
done 687 · unreadable 0 · all 687` — because they count one population.

That matters because the panel applies its filters in two places. Name, language
and status go to the server and change what comes back; coordinate state,
accuracy and location type are applied to what came back. A figure taken over the
server's answer, printed beside a control that filters in the browser, moves for
three of the six controls and sits still for the other three — and nothing on
screen says which kind of control was just used. A count printed beside a filter
is read as a promise about that filter, so each one counts the rows its own
segment shows and nothing wider.

The rest of the filters sit behind one control that says how many are in force
and names them: `1 filter · accuracy precise`. Five dropdowns each reading `any`
say only that five controls exist, and a list shortened by one of them explains
itself nowhere. Each field carries its own label for the same reason.

## Making a Location from the page

A `+` beside the Locations search, and the same `+` in the map's column of
buttons under the drawing tool, open the Explorer's own create dialog, limited to
the Location class, with what is typed in the search as the label. Both are absent
for a Viewer, who may not create entities.

A new Location is used in no statement and starts Pending, so a territory filter
can never list it and the other filters may exclude it. Once it exists the page
clears every filter, asks for the list again and selects the new Location from
the list when it arrives. It is selected from the list and not from the entity the
dialog returns, because a write on this page is checked against the row it was
selected as. The page stops waiting when the reader selects another Location, and
after twenty seconds, when it says the Location was created but the list has not
shown it yet.

**From the map, with nothing selected.** A click on empty map, a shape drawn with
the drawing tool and a coordinate typed under the map all start a Location when no
Location is selected. They ask the same two questions as with a selection,
accuracy and then location type, and both say where the coordinate is, under
"new location". The answers are held, the dialog asks for the label, and the
moment the Location exists the page writes the coordinate on it with its ordinary
write, so the overwrite check, the roles check and the "recently geocoded" record
all apply.

- The draft is held in a ref and taken once, when the dialog reports the Location.
  Dismissing the dialog withdraws it, even while the create request is still
  running, and a Location made afterwards from the `+` never receives it.
- The write is confirmed in advance, because the coordinate was placed on purpose
  for this Location. A template chosen in the dialog may carry a coordinate of its
  own; the one placed replaces it.
- These entry points exist only where the project's coordinate roles are set, since
  otherwise the write that follows the dialog would be refused after the Location
  had been made. The plain `+` does not need them.
- If the write fails after the Location was made, the failure is said once and the
  Location stays, selected and without a coordinate. The shape tool closes with the
  selection, so a drawn shape has to be drawn again.

Creating from the list writes nothing of its own: no coordinate, no accuracy, no
location type. A template chosen in the dialog may carry them, as in the Explorer.

## Selecting nothing

Nothing is a state the page can be in: it is where a new Location starts from, and
it is where the page opens. A bar between the filters and the rows is always
there and says which of the two it is. With a Location selected it is filled, has
an accent edge, and names the Location with its tag and a clear button; with
nothing selected it is a dashed outline that says "nothing selected" and what a
click on the map would do (start a new Location where the page may make one, and
otherwise to pick a row). The row's own highlight says which row, and the bar says
it where the list has been scrolled away from the row. A selection the filters
leave out of the list is still shown in the bar.

The same choice is a "deselect" button in the strip under the map, for a reader who
has folded the list away. Deselecting stops a search still running for the Location,
which has nowhere to show its answer, and ends the wait for a Location just created.
A click on a selected row does not deselect it, and neither does Escape: the arrow
keys move the selection and Escape already closes the menus on the map, so either
would take the selection away by accident.

## While a request runs

A `/suggest` call takes five to ten seconds and returns once, so on its own it
offers nothing to show but elapsed time. The engine's `GET /state/stream` closes
that gap: a Server-Sent Events endpoint pushing the audit array once per second,
where each entry carries a `lastLog` naming the pipeline stage in progress.

The stream is process-global — every client's entries arrive and are filtered
here — so nothing in it may be treated as private.

Entries are matched on `requestId`, which the stream's opening frame carries and
which is the `id` on the audit entries. That identifies the request rather than
the browser that sent it, so the stage line cannot be driven by anything else
this browser, or anyone else's, has running.

The seconds counted beside the run button are drawn by their own component,
`ElapsedSeconds`, from the moment the hook reports the request started. The count
changes four times a second, and held in the hook it would re-render the whole
page, and any modal open over it, for the length of every search.

The engine's progress stream repeats its whole audit every second. A frame equal
to the last one is dropped in the hook before any state is set, because even a
setter that changes nothing makes React call the page's function again.

`clientId` is therefore not an identifier here at all. The server sends a constant
`inkvisitor-<env>` for every browser: the engine's response cache excludes it
from the key, so varying it buys nothing, and a per-browser value would let the
engine's audit log correlate one researcher's whole session. What follows from
that is the activity view's scope — it lists every InkVisitor request the engine
has served, not only this tab's, and says so.

## The three frames of `/suggest/stream`, and the one that is the answer

The page runs `POST /suggest/stream` rather than `POST /suggest`. It answers in
up to three frames: `accepted`, before any work begins, carrying a `requestId`
and nothing else; `provisional`, once the gazetteers have answered and the
matches are grouped; and `final`, once the language model has rated the top ten.

Only `final` is an answer. `accepted` has no `suggestions` array at all, so
anything that renders it crashes rather than misleads, and an `error` frame is
not an answer either — the parser matches the phase by name and treats a stream
that ends without a `final` as a failure.

**Only `final` is promised to arrive.** The engine caches whole responses for six hours,
keyed on the query, and a cached answer has nothing provisional about it — it
arrives as a single `final` frame and the stream closes. Measured against the
live engine on the same query: cold, `provisional` at 7.6 s and `final` 3 ms
later; warm, `final` alone at 13 ms. So the rule is render on `final`, preview on
`provisional` if it comes, and never the other way round; code that waits for the
preview hangs on exactly the requests that were meant to be instant.

`final` replaces the list rather than patching it. The rating feeds the context
gate, which rescores and re-sorts, so a suggestion's position is not settled in
the preview — and `margin`, `contextEvaluated` and `log` are absent from the
preview altogether. A stream that closes after the preview is treated as a
failure here, because rendering an unsettled order as the answer is worse than
reporting that nothing arrived.

## What `cached` and the source timings mean

The `final` frame and `POST /suggest` both carry `cached`. Its consequences for
anything displayed:

- `elapsed_ms` is recomputed per request, so a cache hit honestly reports one or
  two milliseconds. That is a measurement of the cache, not of the work behind
  the answer, so the panel prints "from the engine's cache" in place of a
  duration rather than claiming a place was geocoded in 0.0 seconds.
- `sources[].ms` inside a cached response are the **original** request's
  timings, replayed verbatim. Nothing here renders them; anything that starts to
  must hide or label them when `cached` is true.
- A degraded answer is never cached, so every source a cached response names did
  in fact run.

Two optional flags travel on `sources[]` and are shown in the source report,
because neither is visible in `status`: `partial` means the source answered for
some name variants and not others, so its count is a floor; `benched` means the
source is out because its circuit breaker is open and will return within about a
minute, as against a source whose data failed to load and will not return
without an engine restart.

Nothing this page sends is user-specific — the query, the context vocabularies
and a `clientId` that only labels the engine's audit log — and the engine's cache
key excludes `clientId` deliberately. So two researchers asking the same question
share an answer, which is correct for a public gazetteer lookup. Anything
user-specific added to the request later has to be raised with the engine so it
enters the key.

## When the engine answers 200 and has not done the work

A rate-limited language model does not fail a request. `augment` falls back to
searching the bare name, `evaluate-context` leaves every `contextFit` null, and
what comes back is a plausible-looking result computed without either stage —
with HTTP 200 on it. Worse, that request returns **sooner**, because one name
variant skips most of the gazetteer queue, so any progress meter reading places
per minute speeds up at the moment quality collapses.

Three fields say it happened, and the panel prints a band above the list naming
whichever applies:

- `query.candidates[].llmProvider === "none"` — no name variants were generated,
  so only the name as written was searched.
- `contextEvaluated === false`, when the request carried any criterion at all —
  a region named or drawn, a period, a language, a gazetteer location type. Those criteria
  were never weighed. Absent is not false: the preview frame omits the field
  because the stage has not run yet, which is why the band is computed on the
  final frame only. Each field is asked whether it *says* anything rather than
  whether it is there, because every field is a list and an empty list is as
  truthy as a full one.
- any source with `status: "failed"`, `partial` or `benched`.

Nothing here blocks accepting a suggestion — the researcher may recognise the
place regardless. What they cannot do is notice this by looking at the list.

## Recording what location type it is

A coordinate answers where; the project's location types answer what. The project
defines its own list in the global settings — the Concept a Location is
classified under, whose label is what the location type is called, a mark chosen
from the set of marks and, optionally, the gazetteer location type it answers to. Its description is the Concept's own detail, edited
in the same table and written to the Concept when the window is saved. The gazetteer location
types, the engine's fourteen, are a separate vocabulary: they say what to ask the
gazetteers for, while a location type says what the project calls a Location. The
default list is one location type per gazetteer location type. When several
location types answer to one gazetteer location type, the starred favourite is
offered first and the picker says how many match. Assigning a Concept another
location type holds moves it, since a Concept stands for one location type. The
location types are asked for rather than inferred from the suggestion, in a second
step after the accuracy: a suggestion frequently carries no type of its own, and
where it does, the type is what the sources called the record rather than what the
researcher knows the place to be.
The engine's own `placeType` is marked as a starting point and never preselected.

### Which location types a Location has

A Location has a location type by being classified under the type's Concept, or
under a subclass or a synonym of it, at any depth: what is classified "city" is a
settlement where "city" is a subclass of the Concept assigned to settlement, and
what is classified "civitas" is one too where civitas is a synonym of city. The
page does not walk that hierarchy. It asks the server once for all the assigned
Concepts, `GET /entities/classified-under`, and is told for every classified
entity which of them it comes under, through which Concept, whether that is the
assigned Concept itself (a **direct** location type) or not (an **inferred**
one), and whether another of the project's types lies below this one on the same
classification (**shadowed**). The same answer carries the subclass tree below
each assigned Concept and every Concept of those trees each entity is classified
under, from which the page places the entity within a tree (below). It is open to
every logged-in user, a viewer among them, so the types read the same for everyone.

Only superclass and synonym links count. The Explorer's "include subordinates"
also follows part-of links, and a settlement part is not a settlement: on the
Sept 2026 production data they add 190 Locations to "settlement" that are not.

A location type is shadowed only by one that lies below it. A Location classified
"city", with types for both "city" and "settlement", has both, and shows "city":
the more specific one describes it, and "settlement" is hidden but still applies.
A Location classified "cathedral town", which is below both a religious type and a
settlement type through different parents, shows both, since neither is below the
other. Two synonyms are not below each other and both show. Nothing here is
computed from the number of steps between Concepts.

A Location shows its types side by side: the ones it is classified under itself
first, the inferred ones paler, each in the order the project lists them. A list
row has room for one mark, which is the first, with a count of the others, and the
hover says every one and, for an inferred one, where it comes from ("settlement —
inferred from city"). The panel head and the map's card show them all. An
inferred type cannot be removed from the page, which never edits what it did not
create; the classification it comes from is changed in Detail. In the settings
table a type's count is the Locations that read as it, with the share that is
only inferred beside it, and a warning where the Concept has more subclasses than
the walk can follow, so that some Locations are missing.

### The subclass tree of a location type

Every subclass of a location type's Concept, at every depth, is a location type of
its own. The settings table draws the tree under the row the project set up,
indented by depth and folded or unfolded per group, and the pickers open it as
lists beside one another: hovering a Concept with subclasses (or its arrow, or the
right arrow key) opens them beside it, and any Concept in the tree, a group
included, is chosen by clicking it, which writes one Classification under that
Concept. The tree is read from the superclass relations each time, not stored, so
a subclass added in Detail is offered without anyone editing the settings. A
Concept with two superclasses in the tree is one location type shown under both. A
Concept that is another location type's own Concept is left out of the tree, since
it is that location type.

The mark, the gazetteer location type and the favourite are set on the location type at
the root and shared by its whole tree; a gazetteer location type points at the roots only.
Any Concept of the tree, the root's own included, can be unticked. An unticked
Concept is not offered for a new assignment anywhere (it stays in a picker only as
the way to subclasses that are offered), and a Location already classified under
it still reads as it, with "deactivated for new assignments" in the hover. The
settings store only the unticked Concepts of each tree; a switch above the table
hides them.

A Location classified under a deep Concept reads as that Concept, and the Concepts
above it in the tree are hidden but still apply: they count it, so each row's count
in the settings table is the Locations at it or below it, and the list's filter by
a location type finds the Locations below it too. A Location classified under two
Concepts of one branch shows the deeper one; under two branches, it shows both.

What is classified is read as it was when the page asked, up to thirty seconds
before: a subclass added in Detail shows on the Geocoding page after it is next
reloaded or after a write on it.

Three things follow from the vocabulary being the project's own:

- A type with no Concept assigned in the global settings is shown disabled, with
  the reason on it. Hiding it would misrepresent the vocabulary; offering it and
  refusing the write afterwards wastes the decision.
- "location type" in the personal context turns the second step off. A
  project that has not mapped the fourteen has nothing to write, and the coordinate
  is worth recording without them.
- The accuracy prop points at a Concept, not at a Value this page owns. A write
  never offers a previous accuracy for deletion: that Concept belongs to the
  vocabulary and to every other Location using it.
- The location type is written after the props, as a relation, so a failure there is
  reported while the geometry stays saved; the new Classification is created
  before the old one is removed.

Setting a coordinate from the map asks the same two questions in the same order,
in the menu that opens where the click landed. Leaving the location type undecided there
keeps whatever the Location carries: a map click corrects where a place is and
says nothing about what it is.

A coordinate typed into the latitude and longitude fields under the map asks the
same questions, in a menu at the fields. It is taken only as two decimal numbers,
with a full stop as the decimal mark, from -90 to 90 and from -180 to 180; anything
else opens no menu, and a card above the fields says which of those it failed until
either field is changed.

A shape can also be drawn instead of picked. The shape tool under the map's
layers and region switches draws points, lines and polygons; several shapes of
one kind are saved together as one `Multi*` geometry, and a mix of kinds is
refused when saving. The saved shape then asks the same two questions at its
centre. "Edit current shape" loads the stored geometry back into the tool.

The location type is corrected far more often than a coordinate is, so it is
written on its own, as Classification relations and nothing else: a location type
is never carried by the geometry write, and changing one cannot touch the
coordinate, its accuracy or its sources, nor mint a Value entity to orphan.
Because nothing but relations are written, it works as well on a Location that has
no coordinate yet, which is the page's default view, as on one that has.

**A Location can have several location types, and choosing one adds it.** In the
step after the accuracy, in the menu of a map click and when a type is set on the
marked Locations, one click adds one location type to those the Location has; it
never replaces another, and a type the Location already has, or already comes
under through a subclass or a synonym, is shown and not offered a second time —
adding it would put a second Classification beside the one it comes from. Leaving
the question alone is a row of its own ("leave the location type as it is"), and
removing the location types of the marked Locations is another. In the list row
and the panel head the picker is a set of ticks instead: a click ticks or unticks
one location type and the list stays open to set several, a tick shows at once and
goes back if the write is refused, and one write waits for the last. Unticking
removes only that location type's own Classification. A location type that is
only inferred is not offered to be unticked: the Classification it comes from is
not the page's, and it is changed in Detail.

The list filters by location type, and its options come from the Locations the
other filters leave rather than from the vocabulary. That matters because the
corpus does not state what a place is: a type appears only once a Location has
been geocoded through this page, so on the ungeocoded view — the page's default —
the control reads "no location types recorded yet" and offers nothing, rather than
offering fourteen location types that each empty the list. Options taken from its own result
would instead vanish the moment one was chosen.

Each location type carries a mark from one uniform-stroke set drawn for interface sizes.
A detailed mark loses its detail at sixteen pixels and becomes a smudge — a
village of nine small roofs is a village at 48px and a grey blur in a list. The
mark is the control: in the
list, in the panel head, on a suggestion card and in the map's menu, clicking it
opens the same picker. Every option there carries its mark, its name and a line
saying what it covers, because the fourteen are the engine's vocabulary rather than
ordinary English — "religious" covers a chapel and a monastery, and nobody
guesses that from the word.

A Location stating no location type draws a mark of its own rather than nothing. That is
the state most of the corpus is in, and a blank space reads as a rendering fault
rather than as a fact. A map click or a drawn shape that leaves the question
undecided writes nothing about it: not even the first of the Location's location
types, which may be one it only comes under through a subclass, and which writing
would turn into a Classification nobody made.

## Reading the order on the map

A run ends with a list on the right and a map wherever the researcher last was,
which for an ungeocoded place is the whole of Europe. So the map flies to the
strongest suggestion when a run finishes, and a rating that changes which
suggestion leads moves it again.

What stops it moving for any other reason is a comparison rather than a
dependency array. A leader is a pair of numbers rebuilt on every render, so an
effect keyed on it would fly again on every keystroke elsewhere on the page and
take the map back from someone who had panned away; the flattened coordinate is
compared against the last one flown, and only a different one flies.

Every suggestion is drawn as the same mark. The number in it is the
identification and it is exact where a size ramp is approximate — a reader
comparing two discs is guessing at an order the label already states.

A click on the map draws a ring where it landed, dotted and unfilled, for as long
as the coordinate is being decided. The menu names the coordinate in figures,
which is a poor answer to "is that the spot I meant"; the point is a place on the
map and the map is where it can be checked. Unfilled because nothing has been
recorded there yet.

The order is drawn rather than the score. `score` orders one query and means
nothing between them, so a marker sized by it would claim a precision the number
does not carry; the position in the list is the only thing the engine asserts,
and it is ordinal. Two channels carry it, both readable without a legend: size,
because a bigger mark is a more important mark on every map anyone has seen, and
strength, because a faded mark is one the eye passes over. The ramp takes the same step
per place however long the list is, reaching its faintest by the sixth: beyond a
handful the differences stop meaning anything, and a ramp spread over thirty
draws the twentieth as a contender. Measured against the list's own length
instead, a two-suggestion response drew its runner-up at the faintest the scale
goes — the opposite of what the ramp is for. That faintest is a floor rather than
a vanishing point, because every mark on it is a place some gazetteer returned
and one the researcher may be about to choose.

Every marker carries its rank, permanently, because a card that says "3" beside a
map that numbers only its leader leaves the reader counting. The name arrives
with the names layer, which is where a crowded map is made readable again.

A number is dropped where it would land on one already drawn, recomputed at every
zoom — two places a kilometre apart share a pixel at one scale and are a screen
apart at another. Better-ranked numbers win, because rank is the only thing the
number says: dropping "1" so "17" could be read would invert it. The marker
itself is always drawn; only its number gives way.

Each card carries a control beside its coordinate that moves the map to it. Four
decimal places do not answer "where is that", and a map beside the list exists so
that nobody has to read them. Where the Location already has a coordinate the map
fits both in one view rather than centring on the suggestion: arriving on top of
a place 800 km away, at whatever zoom was already set, answers nothing.

What the control carries is which asking it is, counted rather than timestamped.
Two clicks inside one millisecond give the same timestamp twice and the second
would move nothing.

Colour is left out of it. A suggestion is black on the map and black on its card
— the same disc with the same number in it, so a marker and a row are
recognisably one thing rather than two things about the same place. Whether a
suggestion fell outside the query's region is a claim about the query rather than
about the rank, so it takes the one channel rank does not use: a dashed outline.

The same number appears on the card and on the marker, so the two panels can be
read against each other without counting rows.

## The panel's own shape

One accept control per card rather than four. Four buttons of near-identical text
six cards deep read as a wall instead of a choice, so the accuracy the card leads
with — the one marked for agreeing sources, or for scattered ones where the
matches are scattered — is the button, and the rest of the list sits behind a
caret beside it. Where no accuracy is marked for the card's case, the button
reads "choose the accuracy" and opens the list.

Each card lists the matches behind its suggestion as tags, and one tag is a whole
match: the gazetteer, and the name that gazetteer has for the place. That replaces
three lists which said overlapping things — the record names, the sources that
found them, and a table pairing the two.

Each gazetteer has its own colour, from the theme, so a row of tags says which
sources agree without anything being read. How the source matched the name is
drawn on the tag's border rather than written on it, at one weight throughout: a
continuous line where the returned name is the one searched for, dashed where the
source matched one of its own recorded name forms and calls the place something
else, dotted where it found the record by relevance with no exact form confirmed,
and dotted and faded for the model's own coordinate guess, which matched no
record at all. One weight because a thicker border reads as a heavier tag rather
than a better match, and pulls the eye for a reason nobody can name. Those four
distinctions are the engine's own vocabulary — `alias` and `fuzzy` are honest
reports about a search rather than judgements of a place — and spelled out on
twenty tags in a column they read as a verdict. The words are on each tag's
tooltip, with the coordinate that source gave.

The tags show the strongest few, with one control at the end of the row saying
what the rest are: `show all 74 matches`.

A suggestion is a row in a list of things to choose between. One is open at a
time, and a closed row carries what dismisses it without opening: its name, the
administrative path under it, how many sources stand behind it and how far apart
they are. Four suggestions called `Breslau` are one name and four regions —
Pierce Nebraska, Lavaca Texas, Ontario, Luzerne Pennsylvania — and the path is
the whole of what tells them apart, so it is never truncated.

Opening a row is the gesture that says it is being considered, which is why the
matches, the picture, the provenance and the control that writes are all on the
open card and none of them on a row being scanned. A response the engine did not
separate opens nothing at all: opening its first row would name a leader the
engine declined to name.

The line that names a place carries everything about the place itself: its rank,
its name, its coordinate at the end where it is read last — nobody scans a list of
places by latitude — and a framed control that moves the map to it. What the
gazetteers call it is not a mark on that line but words among the card's other
facts, "settlement by the gazetteers": the marks on this page are the project's own
location types, and the gazetteers' fourteen are another vocabulary that is only
wanted when a location type is chosen for the Location, where the picker says
which of the project's answer to it. Nothing is said where no source named a type,
since "not recorded" would be a claim about the Location. A glyph alone reads as
decoration, and the frame is what says a thing can be pressed.

Four kinds of mark, told apart by shape rather than by weight. A measurement —
`10 sources`, `15.8 km apart` — has no edges, and its figure carries the weight
while its label sits quiet beside it. A record is a rectangle with a hairline,
the only outline in a card that carries information, since its line style says
how the source matched the name. A control is filled. And the card's own rule is
the strongest horizontal ink in the panel: drawn more faintly than its own
contents, a card stops being the thing the eye finds, and twenty-five of them
read as one field of pills rather than as a list.

How a score was arrived at is the tooltip on the score.How a score was arrived at is the tooltip on the score. It is one figure's
arithmetic and the least of what a card is read for, so it reads on the number it
explains rather than as two lines under the card.

The thumbnail grows on hover, because at 4.4 rem it says something is there
rather than showing anything anyone can judge from.

## When the engine did not separate them

Each card's score is drawn as a bar filled against the best score in the same
response — the only comparison a score supports, since its denominator moves
between queries. Where the leader is genuinely ahead this reads at a glance: on
the recorded Breslau response the leader's bar is full and the four suggestions
scoring 0.13 are a seventh of it.

Where it is not ahead, neither the bar nor the number is drawn. Every card within
`margin`'s own threshold of the top — 0.2, the same figure used for "clear
leader" — says "tied" in place of a score, under one line saying how many the
engine left tied. Drawing a flattened bar beside an unflattened decimal put two
marks saying "not ranked" next to one saying "0.52 beats 0.44", and the decimal
won: a number is read without being looked at. The figures stay on the tooltip,
where reading them is a decision rather than a glance. Measured against the live engine over
eighteen queries: seven fall under that threshold, and three suggestions for
`Newton` came back on identical scores and identical on every other published
field too — same source count, same context rating, same spread, none
off-region. Three English villages of that name, each attested twice. Drawing
those as 100, 94 and 93 would invite the eye to order three places the engine did
not order.

The band is measured from the top rather than chained from card to card. Chained,
a long tail of near-equal small scores links end to end: 188 of one query's
suggestions against 4 measured this way.

Two readings of the band are wrong and both were observed. A card outside it is
not thereby wrong — on `Kanth` the correct place, with six sources behind it,
sits third at 17% behind a two-source leader. And a band of one does not mean the
leader is right: `Zobten` returns a margin of 0.67 with a mountain in front, and
the settlement the name refers to appears nowhere in the sixteen suggestions. A
wide margin says the list is ordered, not that it contains the answer.

## What the map draws

The map draws the geocoded Locations the list is showing, and nothing else. The
filters on the left are the page's one statement about what is being worked on,
so a map holding places the list excludes answers the same question twice. Under
the default ungeocoded view that leaves the map empty of markers, which is
correct: none of those places has a coordinate yet.

Its own controls fold away behind one button and cover what is drawn rather than
what is recorded — the other locations, the suggestions being judged, and whether
names show without hovering. They are remembered per browser, because a
researcher who wants only the place in front of them is not making a decision
anybody else has to live with.

Hovering a mark says what it is. A Location the page holds shows its own tag,
its location type, how precisely it is known and its coordinate — enough to tell
several marks in one valley apart before choosing between them. A suggestion
under the pointer shows the whole card the panel would show, and takes
precedence where the two coincide, because a run's marks land on the places they
are candidates for. Clicking a Location's mark selects it, and the list scrolls
to put that row in the middle of its viewport: a map click that left the list
showing a different thousand rows would say nothing about which place it chose.
Selecting from the list itself moves nothing, since the row is already in sight.

Asking to see a point — from a suggestion card, or from the control on a
geocoded row — moves the map and rings what was asked for. The map arriving
somewhere is not on its own an answer to "which of these did I ask about": a
fitted pair puts two marks on screen and a settled view can hold a dozen, and
the one in the middle is only the one asked for when nothing was fitted. The
ring is drawn under every mark, wide enough to leave daylight around one even at
its narrowest, in ink and its ground rather than in any of the colours that
carry a claim about a suggestion. It is not a target for a click or a hover, and
asking for another point moves it rather than adding a second.

It breathes, and then it goes. A ring that is merely present is read once and
stops being seen, so it widens and narrows about its own radius while it is up —
which is also what tells a reader who looked away that this ring is the answer to
their last question and not one left over. It is drawn from a clock rather than
counted in frames, so a tab nobody is looking at drops the movement instead of
slowing it down. It fades over its last three-quarters of a second and is gone
six seconds after it was asked for, so a ring is never left standing over a
Location that is no longer the one being read.

The basemap is a vector style, so what it draws is switchable too. Four groups
are: transport (roads, railways, paths, airports and their names), land cover and
use (woodland, grass, parks, sand, ice, cemeteries), built-up areas and
buildings (the shaded ground of towns and villages, hospital and school grounds, and building footprints), and
points of interest. Only land cover and use starts on: this is a map for places as
they stood across centuries, so what is modern is left out until asked for, and
borders, names, water and relief are always drawn. The built-up areas are one class of the
style's `landuse` source layer, which also holds cemeteries and pitches, so a
`landuse` layer is built-up ground when its filter names a built-up class
(`residential`, `commercial` and the like) and is land use otherwise. Four
things are not, and carry no switch at all — administrative borders, place
names, water and waterways, and the shaded relief. Those are what a place is
judged against, so a control that could remove them would only ever be a way to
break the page quietly. Extruded buildings are never drawn: they are a 3D
reading of a map being used flat, and they cover the marks this page puts on it.
The style draws flat building footprints only up to zoom 14 and extrusions beyond
it, so the page adds a flat fill, copied from the style's own, that carries on
from zoom 14; it belongs to the built-up switch like the footprints it continues.

The groups are read from the style the server sends, by the source layer each of
its layers draws from, rather than from the style's own layer names — `place`
and `boundary` belong to the OpenMapTiles schema and are shared by every style
built on it, while a name like `label_country_2` belongs to one style and is
exactly what a restyle changes. A layer whose source the page does not recognise
is left visible: a style carrying something new shows it, rather than hiding part
of a map for a reason no switch explains.

## Recently geocoded

A strip over the map's left edge, under the search field, lists the places this
browser has just been given a coordinate, newest first, twelve at most. A
researcher moving down the list leaves each place as it is written, and where it
ended up is the question that follows a few minutes later; choosing an entry takes
the map to it. A place written twice appears once, at its latest write.

It is fed by the writer, once per geometry that was saved, so every route that
writes — a suggestion, a map click, a quick geocode, a batch — appears without
having to remember to. A batch therefore fills it. It is kept in the browser's
local storage and nowhere else, like the map's switches: it is a memory of what
this researcher did, not a statement about the data, and the record of what was
written, and by whom, is on the Location itself.

An entry that arrives while the strip is on screen grows into the head of the
list rather than appearing, so a write made from the other side of the page is
noticed; entries already there when the page opens do not animate.

## Showing a position

A coordinate is shown as a mark and not as numbers. The mark says what kind of
geometry the place has — a point, several points, a line, several lines, an area,
several areas — and on hover or focus a card gives the numbers and a small map of
where in the world they are, fixed at about the scale of a country however small
the geometry, so that "which part of the world" is answered without reading a
latitude. A geometry larger than a country sets the scale instead and is fitted.
Choosing the mark copies the position. For anything but a point the position is
the centre of the shape's bounding box, and the card says so and gives the box.

The same card answers every place a position was once printed: the head of the
suggestions panel, each suggestion, the map's search hits, the notice a quick
geocode leaves, and the status dot on a located row in the list. The dot is the
list's only mark of position; the numbers no longer take a column of every row.

The map in the card is the page's own basemap, not interactive and not recoloured
for the dark theme, built when the card opens and removed when it closes so that
at most one is alive. It carries the basemap's attribution.

## Reading a suggestion's spread

`spreadKm` is the **median** distance from a suggestion's highest-scoring match
to each of the others behind it — so half of them sit further out than the number
says, and it is not the width of the group. The engine publishes no field that
is. It can also exceed the merge radius: grouping anchors on the first match and
never recentres, so a chain of matches each within the radius of its neighbour
spans more than the radius.

What it is measured against is `mergeRadiusKm`, on the response. That is derived
from the gazetteer location type rather than fixed — 7.5 km for a church, 12.5 km for a
fortress, 25 km for a settlement, 150 km for a region — so any threshold written
as a constant is wrong for every type but one.

Two readings of `spreadKm` are wrong and are foreclosed here. A suggestion with
one match has no pair to measure and the engine reports zero; two thirds of all
suggestions are in that state, and rendering them as `0.0 km apart` reads as
unanimity. Those say "spread not measured".

The other is a scattered group taken as a precise coordinate. The threshold is
**0.6 × `mergeRadiusKm`**. Its calibration is empirical and was done on
settlements: across four live queries — 623 suggestions — 15 km is the 90th
percentile, and 15 km is 0.6 of a settlement's 25 km radius. Above it the group
is held together by the merge rather than by agreement: Wrocław at 15.8 km across
eleven sources includes the city, its airport and its football stadium. Expressed
as a fraction the same calibration gives 4.5 km for a church, which is where a
scatter most plainly means two different buildings, and 90 km for a region.

Such a card marks the spread and leads with `approximate`. It still offers
`precise`, because a scattered group can be the right place and the researcher
may know it is.

Where the response carries no `mergeRadiusKm` — the preview frame does not, and
neither does an older engine — the threshold falls back to **10 km**, giving
6 km. That is the tighter reading: 10 is below every radius the engine uses
except a church's and a fortress's, so a card judged against the fallback is
flagged sooner rather than passed over in silence, and the final frame corrects
it a moment later.

## Geocoding without reading the run

Most Locations in a corpus are unambiguous, and reading every one of them to
press the same button is work that need not be done. Two controls skip the
reading: a quick action on a row, and a geocode over the marked set. Both ask
the engine, decide from the answer and write it; neither shows the run.

What they will accept is a setting rather than a rule, because it is a judgement
about the corpus. **Clear winner only** — the default — writes nothing unless the
engine separated one answer from the rest by more than its own margin, and
reports the others as skipped for a person to work through. **Highest score**
writes the engine's first answer every time. The default is the strict one: a
batch that guessed would be discovered a thousand rows later, so the setting
that runs without being chosen has to be the one that fails safely.

One refusal outranks the strategy. An answer the engine placed outside the
query's region is not taken however far ahead it scores, because a score says
how well the sources agree about a name and not whether the place they agree on
belongs in this corpus. These are demoted rather than hidden — material does
cross its own borders, and a person weighing one has the region on screen — so a
second setting turns the refusal off for a corpus that is genuinely spread.

Three things they never decide. The accuracy comes from the spread of the
suggestion's own matches, the same reading the card leads with — how precisely a
coordinate locates a place is a fact about the sources, not a preference. Neither
asks the engine anything until both marks are set in Global geocoding. The
location type is written only where the corpus named one to stand for all of
them, and is otherwise left alone. And neither ever replaces a coordinate that is
already recorded: the batch runs over the marked Locations that have none, and
the bar says how many that is before the button is pressed.

A run is sequential and can be stopped. What it wrote is unmarked and everything
else stays marked, so the set left behind is exactly the Locations still wanting
a person — including the ones a stopped run never reached.

A quick geocode that wrote says so in a notice that stays up for twelve seconds:
the place it matched and where that is, the location type, the accuracy, the
gazetteers the written coordinate cites, and the position. The whole notice is a way to the map,
since by the time it lands the researcher has usually looked away and the first
thing they want is to see the answer.

A window reports on the run. It opens when the run starts and again when it ends,
and can be closed in between without stopping anything: the point of a batch is
not having to watch it, and the verdict is what was being waited for. It lists
every Location the run will visit, in the order it will visit them, from the
first frame — a list that grew a row at a time would move under the eye exactly
while it was being read. Each row carries its state and, where nothing was
written, the reason. The marked bar keeps the summary and opens the window again,
and outlives the marks themselves, since a run unmarks what it writes.

The refusals are the work a run leaves behind, so the window is where they are
settled, one press at a time: a control walks to the next Location still wanting
a decision, opens its answers alone and closes the last one behind it, and
choosing an answer moves on by itself. It wraps, so twelve refusals are twelve
presses rather than eleven and a scroll. A Location's name opens it in the panel
and leaves the window, for a refusal that six answers cannot settle — the panel
holds the whole run with its evidence, which is a different question from "which
of these". Each carries the answers the run already paid for — the strongest few,
with their pictures, their scores and where the sources place them — and clicking
one writes it. Off-region answers are not among them: a run that refused to write
one unasked would be making that refusal decorative by then offering it as the
thing to click. A Location that was written shows the answer it was given instead,
which is the one cheap check worth having on a decision nobody read.

The bolt on a row is the same act for one Location, and it keeps none of the
bookkeeping. A record of steps and a window over it exist so that ninety answers
can be read after the fact; one answer wants telling, not filing. So the bolt
becomes a spinner while the engine is being asked — and the row's controls are
held open while it spins, since pressing the bolt disables it and a pointer that
has moved on would leave the wait with nothing to show it — and a message says
how it went: where it landed, or that it was left for the researcher and why.
Clicking that second message opens the Location, which is the whole of what a
refusal leaves to do. It is offered on a Location that already has a coordinate
too, and so is the batch: the engine's answer moves on, and re-checking is the
same act as checking. Neither stops to ask before replacing, because the question
was answered by pressing the control; what was there before is kept in this
browser's write history.

## Finding a place without the full pipeline

`/suggest` is for judging where a historical name belongs. Moving the map, and
naming the point a click landed on, are different questions and use the engine's
`GET /search` and `GET /reverse` instead: one external gazetteer plus the
engine's local indexes, no candidate generation, no scoring, answering in about
a tenth of a second.

That is fast enough to run while someone types, given a debounce. The external
source bills against a daily allowance rather than a per-second limit, so the
constraint is total volume rather than typing speed.

## Feedback to the engine

Every constant in the engine's scoring model is a hand-picked guess, and they
cannot be checked by reasoning — the model it replaced returned 22 suggestions
tied at one value on a real query, which no desk analysis predicted. Researcher
choices are the only thing that produces the missing input, so the page reports
them from the first day rather than as a later addition.

Accepting a suggestion posts it to `POST /feedback` with the query and the
verbatim `suggestions` array. Nothing recorded there influences scoring at
runtime.

Rejecting every suggestion posts `chosen: null` with a **reason** — `not-found`,
`ambiguous` or `other`. The engine no longer stores a free-text note, so none is
asked for. That control exists because
without it the stream is positive-only, and a positive-only stream can show the
ranking was sometimes right but never that it was wrong. The category is not
dressing on the note: hundreds of free-text remarks written mid-task are not
countable, and the two failures it separates argue for opposite fixes —
`not-found` is missing coverage, `ambiguous` is the engine behaving correctly on
thin evidence.

There is no "ranked too low" reason. The whole array is stored verbatim, so an
accepted suggestion's position is computable afterwards.

`chosen`, `query` and `suggestions` are required even on a rejection, so the
response is held in state until the researcher decides rather than discarded once
it has rendered.

## How the page is put together

The page lives in `packages/client/src/pages/Geocoding`. `GeocodingPage.tsx` holds
the state the three panels share and, with its styles file, is all that sits at the
root; the rest is sorted by what it is:

- `containers/` — the stateful parts: `list` (the Locations list, its rows and
  filters), `map`, `suggestions` (the suggestion cards and the query context
  panel) and `modals` (activity, batch, context, overwrite, settings).
- `components/` — presentational pieces reused across containers: `gazetteer`
  (tag, card, mark, picker, match tag), `placeType` (picker, table, icons,
  accuracy picker), `coordinate` (coordinate tag, mini map), `recent` (the
  recently geocoded strip and the quick-geocode notice), `suggestion` (the
  suggestion box and the run's progress) and `map` (the shape drawing panel, the layers panel, the place search and the footer's coordinate fields, and the one square-toggle style the map's three edge buttons share),
  plus `shared/HintLayer`, the one hover hint every `data-hint` attribute uses.
- `hooks/` — every `use…` hook and the place-type context. The map is built from `useMapStyle` (the renderer and its style), `useMapMarks`, `useMapCamera`, `useMapPointer` and `useRegionDraw`.
- `utils/` — logic with no React: `engine` (the HTTP client, stream, fixture
  mode, integrity notes), `map` (basemap grouping, layers, preferences, focus,
  drawing), `suggestions` (labels, ranking, scatter, quick pick), `write` (the
  plan and execution of a write, batches, recents), `context` (context fields,
  settings, list groups, gazetteer data) and `test` (the render helper).
- `types/` — the engine's contract (`engine.ts`) and page types (`page.ts`).
- `fixtures/` — recorded data: the engine response served in fixture mode and the
  basemap style layers the grouping tests run against.

A hover hint is written as `data-hint="text"`, never as the browser's `title`:
one listener on the document draws it with the app's tooltip, so a hint adds no
element to the control that carries it.

One collection feeds everything. `useGeocodingBrowse` runs the Location search
and the batched lookup of the Value entities its props point at, and both the
list and the map read the result — a map showing different places from the list
beside it is the failure that arrangement forecloses.

`useGeocodingConfig` resolves the three settings layers into one object, per
field, so a partial personal override never blanks a project assignment.

The write is split in two on purpose. `planGeocodingWrite` is pure: it decides
what will be created, what will be replaced and what will be deleted, and refuses
with a reason when the project has no Concept for something. `executeGeocodingWrite`
performs it, and its ordering is the only safety available — see below.

`useGeocodingSuggest` allows one engine request at a time. That is not a
simplification: the engine generates each audit entry's id internally and never
returns it, so two concurrent requests from one browser cannot be told apart on
the progress stream.

## Why the write is ordered the way it is

`PUT /entities/:entityId` persists the raw request body, and the store replaces
arrays rather than merging them. So a `props` array built from a snapshot read
before someone else's write silently erases that write — and between this page's
read and its write sit an engine call of several seconds and however long a
researcher spends deciding. There is no version field on entities and no conditional update.

Therefore: create every child entity first, re-read the Location, refuse if its
coordinate changed, write it exactly once, and only then delete the Values the
write displaced — through the route that refuses an entity something else still
refers to, never a raw delete.

That is not atomic. It narrows the window from minutes to milliseconds and turns
a silent loss into a refusal the researcher sees.

An EDIT audit records the new state and not the old one, and the restore route
recreates deleted entities rather than undoing edits, so what a coordinate used
to be exists nowhere the platform keeps. The page therefore records the previous
props and references itself before writing.

## The legacy coordinates

1100 Locations carry coordinates in an older shape: a single Concept
`coordinates (lat; long)` whose Value label holds both numbers as one
`"44.49715; 11.34687"` string, with a child prop `localisation precision` valued
`precise` or `approximate`.

That shape cannot be adopted by pointing settings at it, because one Value entity
cannot serve two props at the first level. 1099 of them have been converted into the
geometry-and-accuracy form — accuracy taken from the precision child where it existed (681 `precise`,
361 `approximate`) and `unknown` for the 57 without one. The remaining Location,
`diocesis Tudensis`, has a coordinate prop whose value points at nothing. That
conversion wrote the accuracy beside the geometry, the shape `nestGeocodingAccuracyJob`
moves under it.

The legacy props were left in place rather than deleted, so the conversion is
reversible and the original strings stay readable. They are inert: nothing reads
them, because geocoded state is read from the configured Concepts above.

## Future versions

Each item is here because it was considered and deliberately deferred, not
because it was overlooked. Numbers persist: an item that moves into the release
leaves its number behind rather than freeing it, so gaps are expected. F7 and F17
became the feedback section above.

**F1 · More than one coordinate per Location.** A disputed identification, or a
place that moved, has no representation — the props are zero-or-one, and
re-geocoding overwrites in place.

**F2 · Coordinates on classes other than Location.** An Event or a Person's
birthplace would use the same prop convention.

**F3 · Batch auto-geocode.** The engine now ships a runner (`batch/run.ts` in its
repo) that takes the corpus as JSONL and resumes on re-run, so the open work on
this side is exporting the corpus with its criteria rather than writing a driver.
Criteria are not decoration: they are the difference between `Kanth` resolving to
Kąty Wrocławskie and to an unrelated village.

Measured by the engine on 40 Silesian placenames: 11.4 locations per minute, or
about two hours for 1391. The ceiling is Nominatim's one request per second,
enforced by a process-global queue, so **concurrency does not help** — two
workers ran at the same rate and degraded 5% of results doing it. Any run must
send `providers: ["mistral"]`: that provider's allowance is per minute, where the
default's is per day and works out at roughly 87 places. Leave `providers` unset
for a researcher at a keyboard, where the default answers a single request faster
and no daily budget is in reach.

Whatever drives such a run must record the degradation checks above per row and
re-run those rows. A corpus that silently contains bare-name geocodes is worse
than one with visible holes.

**F4 · Server-side pagination of the locations list.** The list is filtered and
paged in the browser; 2491 Locations fit comfortably, a much larger corpus would
not.

**F6 · `add note` on a Location.** The wireframe's other non-obvious row action
has nowhere to go under the current entity model. Its sibling, `flag as
ambiguous`, is built — it is the `ambiguous` reason on a rejection.

**F9 · Custom map overlays.** User-added GeoJSON and WMS layers, and the storage
that lets a layer definition outlive the browser session. The basemap panel is
the surface these would join: it already switches groups of layers and remembers
the choice per browser.

**F10 · Per-territory context overrides.** A default region, period, language and
gazetteer location type per territory, so a register from Languedoc does not inherit the
project-wide region.

**F12 · Recording which engine run produced a coordinate.** Engine version, run
timestamp, and the margin and agreement at the time. The audit trail records that
a coordinate changed, not what the evidence was.

**F13 · A finer owner/user split.** Roles are owner-only and context is personal,
which is the coarse version. Some context — a project-wide period, say — arguably
belongs to the project rather than to whoever set it last.

**F14 · Removing the legacy coordinate props.** They are inert once the
conversion is trusted, and 1099 Locations showing two coordinate representations
in the detail panel is clutter.

**F15 · Unattended acceptance.** The button that would accept the leading
suggestion without review is not built, and neither is the condition under which
that is safe. The condition under which that is safe should be configurable, and
must not be a threshold on `score`, which is not comparable between places. The
engine states that every constant it would be built from is a hand-picked guess,
so whatever condition ships must say so where the researcher can read it.

**F16 · Typing a coordinate.** Clicking the map sets one, and the detail box
takes one by hand, but there is no field on this page for pasting a pair of
numbers from a source that is not a gazetteer.
