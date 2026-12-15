"""Chapter / long-form schemas (F1 write workshop). Mirrors the n8n ``write_chapter`` worker."""

from __future__ import annotations

from typing import Any, Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field, model_validator


class WriteChapterRequest(BaseModel):
    """Public ``/v1/chapters/write`` shape — also the internal step payload."""

    model_config = ConfigDict(extra="ignore")

    project_id: UUID
    chapter_number: int
    # A unique id for THIS write run. The n8n path always supplied it; the engine hub (Path B, CR-004)
    # and Eve do not, so it defaults — a missing run id must not 500 the whole chapter write.
    chapter_run_id: UUID = Field(default_factory=uuid4)
    llm_strategy: Literal["sonnet", "haiku", "hybrid-draft-polish", "hybrid-smart", "tier-default"] = (
        "tier-default"
    )
    research_topic: str | None = None
    style_directives: list[str] = Field(default_factory=list)
    sub_chapter_count_override: int | None = None
    use_qa_report_as_input: bool = False
    citation_mode: Literal["auto", "invisible", "inline"] = "auto"


class WriteChapterResponse(BaseModel):
    chapter_id: UUID
    chapter_run_id: UUID
    content_text: str
    word_count: int
    sub_chapter_count: int
    bible_entries_added: int = 0
    craft_passes: int = 0  # how many craft-revision passes ran (0 = single draft)
    craft_qa: dict[str, float] | None = None  # final craft-QA scores when the revision loop ran
    # Two-cycle QA telemetry: QA cycle 1 detects drift (vs outline/arc/roster) + research gaps;
    # QA cycle 2 corrects the drift and weaves in the researched facts. Surfaced for review.
    drift_report: dict[str, object] | None = None  # DriftReport from QA cycle 1 (pre-correction)
    research_gaps_filled: list[str] = Field(default_factory=list)  # research topics grounded at write-time
    research_facts: str = ""  # the period facts / local color woven into the chapter as written
    sub_chapter_briefs: list[dict[str, object]] = Field(default_factory=list)  # the chapter's sub-beats
    # Prompt-cache effectiveness across the sub-chapter calls (high cache_read vs input = caching works).
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0


class SubChapterBrief(BaseModel):
    """One sub-chapter beat in a chapter's fan-out plan (E2E-4 rich schema).

    ``beat`` is the legacy field the writer consumes; ``brief`` is its alias in the chapter-outline
    contract. The arc fields carry the dual-arc grounding: ``arc_beat`` names THIS chapter's arc stage
    (the chapter-level arc, which may override the book arc) and ``connects_to_book_arc`` ties the
    sub-chapter back to the book-level arc stage so the two never cross-contaminate."""

    model_config = ConfigDict(extra="ignore")

    number: int | None = None
    title: str = ""
    beat: str = ""
    pov_character: str = ""
    # E2E-4 chapter-outline fields
    brief: str = ""
    # What CHANGES by the end of this section. The planner prompt asked for "at least one story turn
    # each" in a trailing clause and there was nowhere to put the answer, so nothing forced the model
    # to name one and the writer never received it. Measured across 96 chapters: story_turn_density
    # scored 0.79 and was under threshold in 51 of them, with findings like "the final section
    # contains no story turn at all — roughly 5-6 pages of aftermath". A field the plan must fill is
    # the difference between asking and requiring.
    story_turn: str = ""
    arc_beat: str = ""
    characters: list[str] = Field(default_factory=list)
    setting: str = ""
    emotional_tone: str = ""
    connects_to_book_arc: str = ""

    @model_validator(mode="after")
    def _sync_brief_beat(self) -> SubChapterBrief:
        # brief and beat are aliases — keep both populated so the writer (reads beat) and the
        # chapter-outline contract (reads brief) agree regardless of which the model emitted.
        if self.brief and not self.beat:
            self.beat = self.brief
        elif self.beat and not self.brief:
            self.brief = self.beat
        return self


class SubChapterPlan(BaseModel):
    """Plan that splits one chapter into N sub-chapters for depth (F1-1 fan-out)."""

    model_config = ConfigDict(extra="ignore")

    subchapters: list[SubChapterBrief] = Field(default_factory=list)

    @model_validator(mode="before")
    @classmethod
    def _coerce(cls, data: Any) -> Any:
        """Tolerate {subchapters|sub_chapters|chapters: [...]} and bare-string lists."""
        if isinstance(data, list):
            data = {"subchapters": data}
        if isinstance(data, dict):
            arr = data.get("subchapters") or data.get("sub_chapters") or data.get("chapters")
            if isinstance(arr, list):
                norm = [{"beat": x} if isinstance(x, str) else x for x in arr]
                data = {**data, "subchapters": norm}
        return data


class BibleEntry(BaseModel):
    entry_type: Literal["character", "place", "object", "concept", "event"]
    name: str
    description: str


class QaReport(BaseModel):
    chapter_id: UUID
    scores: dict[str, float]
    findings: list[dict[str, str]] = Field(default_factory=list)


class GenreEval(BaseModel):
    """LLM genre-fit score for a chapter (F1-2 genre-eval)."""

    model_config = ConfigDict(extra="ignore")

    genre_score: float = Field(ge=0.0, le=1.0)
    notes: list[str] = Field(default_factory=list)

    @model_validator(mode="before")
    @classmethod
    def _coerce(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        out = dict(data)
        if not ({"genre_score", "notes"} & set(out)) and len(out) == 1:
            inner = next(iter(out.values()))
            if isinstance(inner, dict):
                out = dict(inner)
        v = out.get("genre_score")
        if isinstance(v, (int, float)) and v > 1:  # 0-100 -> 0-1
            out["genre_score"] = round(v / 100.0, 3)
        notes = out.get("notes")
        if isinstance(notes, str):
            out["notes"] = [notes] if notes.strip() else []
        return out


_BIBLE_TYPES = {"character", "place", "object", "concept", "event"}


class BibleExtract(BaseModel):
    """A chapter's extracted story-bible entries (F1-2 extract-bible)."""

    model_config = ConfigDict(extra="ignore")

    entries: list[BibleEntry] = Field(default_factory=list)

    @model_validator(mode="before")
    @classmethod
    def _coerce(cls, data: Any) -> Any:
        if isinstance(data, list):
            data = {"entries": data}
        if not isinstance(data, dict):
            return data
        arr = data.get("entries") or data.get("bible") or data.get("items") or []
        norm = []
        for e in arr if isinstance(arr, list) else []:
            if not isinstance(e, dict):
                continue
            t = str(e.get("entry_type") or e.get("type") or "concept").strip().lower()
            if t not in _BIBLE_TYPES:
                t = "concept"
            name = e.get("name") or e.get("title")
            desc = e.get("description") or e.get("desc") or ""
            if name:
                norm.append({"entry_type": t, "name": str(name), "description": str(desc)})
        return {"entries": norm}


class ChapterCraftQa(BaseModel):
    """LLM-scored craft-QA result — "does the chapter follow the writing-craft guides?"

    The dimensions map to the Follett craft rubrics (Writing Craft vault pages): each is the answer
    to a "does X follow the guide?" question. ``findings`` lists concrete violations with a fix.
    """

    model_config = ConfigDict(extra="ignore")

    # Every dimension defaults to 1.0 ("not flagged"): the model intermittently returns `null` for a
    # dimension it can't assess (e.g. outline_follows_guide when the QA prompt has no outline to
    # compare against). A single null used to fail the WHOLE QA (required float, None disallowed) ->
    # _score_chapter swallowed it -> craft_qa: null. The validator now coerces null/missing/non-numeric
    # to the default so one un-assessable dimension never discards the rest of the scores.
    character_follows_guide: float = Field(default=1.0, ge=0.0, le=1.0)
    outline_follows_guide: float = Field(default=1.0, ge=0.0, le=1.0)
    dialogue_follows_guide: float = Field(default=1.0, ge=0.0, le=1.0)
    prose_transparent: float = Field(default=1.0, ge=0.0, le=1.0)
    story_turn_density: float = Field(default=1.0, ge=0.0, le=1.0)
    no_boring_paragraphs: float = Field(default=1.0, ge=0.0, le=1.0)
    period_language_ok: float = Field(default=1.0, ge=0.0, le=1.0)
    character_consistency: float = Field(default=1.0, ge=0.0, le=1.0)
    # Places the chapter asserts a historical/period fact that should be researched/verified, or where
    # a researched detail would deepen the scene. Each: a short phrase. Drives "add research if needed".
    research_gaps: list[str] = Field(default_factory=list)
    # `Any` rather than `str` for the values. Two things legitimately put non-strings in here and
    # both were breaking a whole chapter's scores:
    #   * the QA prompt tells the model to leave `quote`/`replacement` EMPTY when a finding is about
    #     the chapter as a whole rather than a passage — it answers `null`, and a `dict[str, str]`
    #     rejects that, failing validation for all eight scores over a correctly-formed finding.
    #   * `anchor_findings` stamps a boolean `quote_verified` after the model has answered.
    # Observed scoring 91 chapters in one run: one chapter lost every score to
    # `findings.5.quote Input should be a valid string [input_value=None]`.
    findings: list[dict[str, Any]] = Field(default_factory=list)

    @model_validator(mode="before")
    @classmethod
    def _unwrap_scores_envelope(cls, data: Any) -> Any:
        """Tolerate the ``{"scores": {...}, "findings": [...]}`` envelope the LLM sometimes returns.

        Observed on a live DB regression: the model nests the seven dimensions under a ``scores``
        key instead of emitting them flat. Hoist them so validation passes, and coerce any score
        given as a 0-100 int to the 0-1 float the schema expects.
        """
        if not isinstance(data, dict):
            return data
        out = dict(data)
        # Unwrap a single-key wrapper envelope, e.g. {"chapter_craft_qa": {...}} or {"qa": {...}},
        # which the model sometimes adds around the real object (observed on a live run).
        dims = {
            "character_follows_guide",
            "outline_follows_guide",
            "dialogue_follows_guide",
            "prose_transparent",
            "story_turn_density",
            "no_boring_paragraphs",
            "period_language_ok",
            "character_consistency",
        }
        if not (dims & set(out)) and len(out) == 1:
            inner = next(iter(out.values()))
            if isinstance(inner, dict):
                out = dict(inner)
        scores = out.pop("scores", None)
        if isinstance(scores, dict):
            for k, v in scores.items():
                out.setdefault(k, v)
        for dim in dims:
            v = out.get(dim)
            if isinstance(v, bool) or not isinstance(v, (int, float)):
                # null / "N/A" / missing / a bool: the model couldn't (or wouldn't) score this
                # dimension — drop it so the field's default (1.0 = not flagged) applies instead of
                # failing the whole QA.
                out.pop(dim, None)
            elif v > 1:
                out[dim] = round(v / 100.0, 3)  # 0-100 scale -> 0-1
        return out


class RepairCheck(BaseModel):
    """What a repair actually did, judged by reading the chapter before and after it.

    ``resolved`` / ``unresolved``: the drift findings the repair was asked to fix, sorted by whether
    the revised text fixes them. ``introduced``: problems the revised text has that the original did
    not — a fact stated two incompatible ways, a contradiction of the roster or the beat, a name,
    relationship or detail the original had right that the revision changed or dropped. A repair with
    anything in ``introduced`` is not kept. ``introduced_in``: for a passage repair, the paragraph
    numbers whose edits caused those problems, so the clean edits can be kept without them.
    """

    model_config = ConfigDict(extra="ignore")

    resolved: list[str] = Field(default_factory=list)
    unresolved: list[str] = Field(default_factory=list)
    introduced: list[str] = Field(default_factory=list)
    introduced_in: list[int] = Field(default_factory=list)


class PassageEdit(BaseModel):
    """One scoped change a drift fix makes: paragraph ``paragraph`` (1-based, as numbered in the
    prompt) becomes ``text``, or — with ``insert_after`` — ``text`` is added as a new paragraph after
    it. ``fixes`` names the finding it answers."""

    model_config = ConfigDict(extra="ignore")

    paragraph: int
    text: str
    insert_after: bool = False
    fixes: str = ""


class PassageFix(BaseModel):
    """A drift fix as a list of paragraph edits, never a rewritten chapter. ``skipped``: findings the
    fix left alone, each with why (wrong per the roster or the chapter, or not fixable locally)."""

    model_config = ConfigDict(extra="ignore")

    edits: list[PassageEdit] = Field(default_factory=list)
    skipped: list[str] = Field(default_factory=list)


class DriftFinding(BaseModel):
    kind: str
    detail: str
    location: str | None = None


class DriftScanResult(BaseModel):
    chapter_id: UUID
    findings: list[DriftFinding] = Field(default_factory=list)


class DriftReport(BaseModel):
    """QA cycle 1 output — does the written chapter drift from the plan?

    ``story_drift``: ways the chapter deviates from the OUTLINE / story arc (wrong or missing beats,
    events that contradict the planned arc, continuity breaks). ``character_drift``: ways a character
    acts/looks/sounds inconsistently with the established roster (renamed, changed trait/age/role,
    out-of-character action, wrong relationship). ``research_gaps``: period facts / local color /
    events to verify or add. ``aligned`` is True only when none of the three lists has a real issue.
    QA cycle 2 consumes this to correct the drift and weave in the researched facts.
    """

    model_config = ConfigDict(extra="ignore")

    aligned: bool = True
    story_drift: list[str] = Field(default_factory=list)
    character_drift: list[str] = Field(default_factory=list)
    research_gaps: list[str] = Field(default_factory=list)

    @model_validator(mode="before")
    @classmethod
    def _coerce(cls, data: Any) -> Any:
        """Tolerate a single-key wrapper, dict-shaped drift entries, and an `aligned` derived from
        empty lists when the model omits it."""
        if not isinstance(data, dict):
            return data
        out = dict(data)
        keys = {"story_drift", "character_drift", "research_gaps", "aligned"}
        if not (keys & set(out)) and len(out) == 1:
            inner = next(iter(out.values()))
            if isinstance(inner, dict):
                out = dict(inner)
        for k in ("story_drift", "character_drift", "research_gaps"):
            v = out.get(k)
            if v is None:
                out[k] = []
            elif isinstance(v, str):
                out[k] = [v] if v.strip() else []
            elif isinstance(v, list):
                # entries may be plain strings, {"item": ...}/{"issue": ...} dicts, or stray None/empty
                # values — flatten to non-empty phrases (a None element must not crash the validator).
                flat = []
                for x in v:
                    if x is None:
                        continue
                    if isinstance(x, str):
                        s = x
                    elif isinstance(x, dict):
                        # The shape the detector actually returns in the field is
                        # {"character": …, "inconsistency": …} — measured in live chapter_qa_v2
                        # rows, where it was missing from this list and so fell through to
                        # `str(x)`, putting a Python dict repr in front of the user and into the
                        # story bible. Combined as "who: what" rather than dropping either half.
                        who = str(x.get("character") or x.get("name") or "").strip()
                        what = str(
                            x.get("inconsistency")
                            or x.get("item")
                            or x.get("issue")
                            or x.get("detail")
                            or x.get("problem")
                            or x.get("description")
                            or ""
                        ).strip()
                        s = f"{who}: {what}" if who and what else (what or who or str(x))
                    else:
                        s = str(x)
                    if s.strip():
                        flat.append(s)
                out[k] = flat
        if "aligned" not in out:
            out["aligned"] = not (out.get("story_drift") or out.get("character_drift"))
        return out


class BrainstormStoryRequest(BaseModel):
    project_id: UUID
    requirements: str
    story_arc: str | None = None
    research_topic: str | None = None


class BrainstormStoryResponse(BaseModel):
    outline: dict[str, object]


class StoryOutline(BaseModel):
    """Craft-composed outline (parity with the DB outline JSONB shape + Follett plot fields)."""

    model_config = ConfigDict(extra="ignore")

    title: str = "Untitled"
    premise: str = ""
    themes: list[str] = Field(default_factory=list)
    story_arc_name: str = ""
    dramatic_question: str = ""
    wow_factor: str = ""
    characters: list[dict[str, object]] = Field(default_factory=list)
    chapters: list[dict[str, object]] = Field(default_factory=list)

    @model_validator(mode="before")
    @classmethod
    def _coerce(cls, data: Any) -> Any:
        """Tolerate string themes + an {outline:{...}} envelope from the LLM."""
        if isinstance(data, dict):
            if isinstance(data.get("outline"), dict):
                data = data["outline"]
            themes = data.get("themes")
            if isinstance(themes, str):
                data = {**data, "themes": [t.strip() for t in themes.split(",") if t.strip()]}
        return data


class ResearchRequest(BaseModel):
    project_id: UUID | None = None
    topic: str
    depth: Literal["quick", "standard", "deep"] = "standard"


class ResearchReportRow(BaseModel):
    id: UUID | None = None
    topic: str
    questions: list[str]
    report_markdown: str


class ResearchQuestion(BaseModel):
    """One craft-derived research question (follett_seeds.research.derive categories)."""

    model_config = ConfigDict(extra="ignore")

    question: str
    # Free string, not a Literal: the LLM returns the category in many casings/spellings
    # ("PROFESSION / ROLE", "FRAMEWORK") that a strict enum rejects. Normalised in the validator.
    category: str = "framework"
    why: str = ""

    @model_validator(mode="before")
    @classmethod
    def _norm_category(cls, data: Any) -> Any:
        if isinstance(data, dict) and isinstance(data.get("category"), str):
            c = data["category"].strip().lower().replace(" / ", "_").replace("/", "_").replace(" ", "_")
            data = {**data, "category": c or "framework"}
        return data


class ResearchPlan(BaseModel):
    """Output of the derive step — 8-15 scene-generating questions across the craft categories."""

    model_config = ConfigDict(extra="ignore")

    questions: list[ResearchQuestion] = Field(default_factory=list)

    @model_validator(mode="before")
    @classmethod
    def _coerce(cls, data: Any) -> Any:
        """Tolerate a bare list of questions or {questions:[strings]} from the LLM."""
        if isinstance(data, list):
            data = {"questions": data}
        if isinstance(data, dict):
            qs = data.get("questions")
            if isinstance(qs, list):
                data = {**data, "questions": [{"question": q} if isinstance(q, str) else q for q in qs]}
        return data


class SeriesEndingJudgement(BaseModel):
    """How well a chapter works as the LAST chapter of one book in a series.

    Two separate questions, because a series book has to do both: settle the story THIS book
    promised, and hand the reader a larger question that only the next book answers. A cliffhanger
    does the second and not the first — the reader closes the book feeling it was cut short, which
    is what turns a series into one bad review per volume. A neat resolution does the first and not
    the second, and gives no reason to buy on.
    """

    model_config = ConfigDict(extra="ignore")

    # 0-1: does the ending settle the question or conflict this book has been driving towards?
    closes: float = Field(default=0.5, ge=0.0, le=1.0)
    # 0-1: does it open or sharpen a larger question that carries into the next book?
    opens: float = Field(default=0.5, ge=0.0, le=1.0)
    # True when the pages stop inside a scene with its action suspended (a cut, not an ending).
    mid_scene: bool = False
    # One sentence each: what this ending settles; the question the reader carries forward.
    resolved: str = ""
    carried: str = ""
    # Why it does or does not work as the end of a series book. One sentence.
    reason: str = ""


class BookMarketing(BaseModel):
    """The copy that sells the book, which lives in the KDP dashboard rather than in the file.

    Written from the manuscript rather than from the outline on purpose: an outline describes what
    was planned, and a blurb has to promise what is actually on the page. The two drift, and a blurb
    that promises the outline is how a book earns its first one-star review.
    """

    model_config = ConfigDict(extra="ignore")

    # The Amazon description. KDP allows 4,000 characters; good ones are far shorter.
    blurb: str = ""
    # A shorter, harder cut for the back of the paperback — it is read standing up, in a shop.
    back_cover: str = ""
    # One line for the top of the listing.
    hook: str = ""
    # KDP gives exactly seven slots, and they are PHRASES a reader would type, not single words.
    keywords: list[str] = Field(default_factory=list)
    # Up to three BISAC categories, as Amazon states them.
    categories: list[str] = Field(default_factory=list)
    # Comparable published titles, which is how a listing finds its shelf.
    comparable_titles: list[str] = Field(default_factory=list)
    # Author Central bio, third person.
    author_bio: str = ""


class AuthorProfile(BaseModel):
    """The facts a bio is built from.

    A bio cannot be written from the manuscript. Everything in one — where someone lives, what they
    did before, what connects them to the material — is a fact about a person, and a model asked for
    a bio without them will either invent credentials or produce "This is his debut novel", which is
    what happened. So the facts are collected, and the writer is forbidden to add any.
    """

    model_config = ConfigDict(extra="ignore")

    name: str = ""
    # How the bio refers to this author. Empty is a real answer, not a missing one: the writer then
    # uses the surname rather than picking a pronoun, because guessing one is wrong about who
    # somebody is, printed on a cover.
    pronouns: str = ""
    lives: str = ""  # "Baltimore, Maryland"
    background: str = ""  # career and expertise, especially where it touches the book
    credentials: list[str] = Field(default_factory=list)  # degrees, awards, memberships
    prior_work: list[str] = Field(default_factory=list)  # earlier books, articles, films
    why_this_book: str = ""  # the connection to this material
    personal: str = ""  # the human detail that stops a bio reading as a CV
    links: list[str] = Field(default_factory=list)  # site, socials

    def is_empty(self) -> bool:
        """Nothing to write from."""
        return not any(
            [
                self.lives,
                self.background,
                self.credentials,
                self.prior_work,
                self.why_this_book,
                self.personal,
            ]
        )


class MarketingRevision(BaseModel):
    """One round of the review loop, kept so a change can be compared and undone."""

    model_config = ConfigDict(extra="ignore")

    revision: int = 1
    instructions: str = ""  # what the author asked to change, verbatim
    changed: list[str] = Field(default_factory=list)  # which fields the writer touched
    note: str = ""  # one line on what was done and why


class BioOnly(BaseModel):
    """Just the bio. Its own schema so the bio writer cannot wander into the blurb."""

    model_config = ConfigDict(extra="ignore")

    author_bio: str = ""


class RevisedMarketing(BookMarketing):
    """A revision of the listing copy, carrying its own audit trail.

    `changed` and `note` are read by the author to see whether the writer understood the
    instruction — which matters more than the copy itself on the first pass round a review loop.
    """

    changed: list[str] = Field(default_factory=list)
    note: str = ""


class SeriesTitleCandidate(BaseModel):
    """One suggested title for a book in a series, tied to the words in the book it came from."""

    model_config = ConfigDict(extra="ignore")

    title: str = ""
    # Verbatim words from the supplied text the title grew from. Checked in code: a title whose
    # phrase is not in the book is a title about some other book.
    phrase: str = ""
    why: str = ""


class SeriesTitleBook(BaseModel):
    model_config = ConfigDict(extra="ignore")

    index: int = 0
    candidates: list[SeriesTitleCandidate] = Field(default_factory=list)


class SeriesTitles(BaseModel):
    model_config = ConfigDict(extra="ignore")

    books: list[SeriesTitleBook] = Field(default_factory=list)


class SeriesDescription(BaseModel):
    """The series-level pitch: what the whole series is, with book one as the way in."""

    model_config = ConfigDict(extra="ignore")

    description: str = ""
    tagline: str = ""


class BookEndingDraft(BaseModel):
    """A revised close for one book of a series, for the author to accept or not."""

    model_config = ConfigDict(extra="ignore")

    # A sentence copied verbatim from the chapter: the new ending replaces everything from it on.
    replace_from: str = ""
    new_ending: str = ""
    resolved: str = ""
    carried: str = ""


class CodaPlan(BaseModel):
    """The plan for one closing scene added after a book's last chapter, before any prose is written.

    It is the chapter outline for the scene (the same fields a sub-chapter brief carries), the hook it
    ends on, what it settles and hands on, and the real-world details it needs checked first.
    """

    model_config = ConfigDict(extra="ignore")

    title: str = ""
    beat: str = ""
    pov_character: str = ""
    characters: list[str] = Field(default_factory=list)
    setting: str = ""
    emotional_tone: str = ""
    story_turn: str = ""
    arc_beat: str = ""
    connects_to_book_arc: str = ""
    # The last beat of the scene: what the reader is left wanting the next book to answer.
    hook: str = ""
    resolved: str = ""
    carried: str = ""
    # One sentence for the chapter outline's beat, and one for the next book's opening chapter's bridge.
    outline_beat: str = ""
    next_bridge: str = ""
    # Concrete real-world or in-book facts the scene depends on, to check before it is written.
    research_questions: list[str] = Field(default_factory=list)


class RecapDraft(BaseModel):
    """A spoken "previously" recap for the front of a book in a series."""

    model_config = ConfigDict(extra="ignore")

    text: str = ""


class PassageRewrite(BaseModel):
    """One passage rewritten to answer one review finding."""

    model_config = ConfigDict(extra="ignore")

    text: str = ""


class CanonOutlineCharacter(BaseModel):
    """A change to a cast member already in the outline."""

    model_config = ConfigDict(extra="ignore")

    name: str = ""
    new_name: str = ""
    description: str = ""
    reason: str = ""


class CanonBibleEntry(BaseModel):
    """A story bible entry to bring in line with the manuscript (or to add)."""

    model_config = ConfigDict(extra="ignore")

    action: str = "update"
    entry_type: str = "character"
    name: str = ""
    new_name: str = ""
    description: str = ""
    reason: str = ""


class CanonSync(BaseModel):
    """What the outline and story bible must change so they agree with a chapter the author has settled."""

    model_config = ConfigDict(extra="ignore")

    summary: str = ""
    outline_title: str = ""
    outline_beat: str = ""
    outline_pov_character: str = ""
    outline_reason: str = ""
    outline_characters: list[CanonOutlineCharacter] = Field(default_factory=list)
    bible: list[CanonBibleEntry] = Field(default_factory=list)


class CliffhangerOption(BaseModel):
    """One way to end a book so the reader needs the next one."""

    model_config = ConfigDict(extra="ignore")

    title: str = ""
    hook: str = ""
    scene: str = ""
    uses: str = ""
    avoid: str = ""


class CliffhangerOptions(BaseModel):
    model_config = ConfigDict(extra="ignore")

    options: list[CliffhangerOption] = Field(default_factory=list)


class UnsupportedClaims(BaseModel):
    """Claims in a recap that the source material does not support."""

    model_config = ConfigDict(extra="ignore")

    claims: list[str] = Field(default_factory=list)


class ContinuityFindings(BaseModel):
    """What a new closing scene contradicts, or invents, against the books around it."""

    model_config = ConfigDict(extra="ignore")

    problems: list[str] = Field(default_factory=list)
    # Inconsistencies already in the book itself (a name spelled two ways), which this scene did not cause: told to the
    # author, never held against the scene.
    existing_inconsistencies: list[str] = Field(default_factory=list)
