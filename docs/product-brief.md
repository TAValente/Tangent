# Tangent Product Brief (Repo Version v1)

This document is intended to serve as the current source of truth for Tangent product philosophy and MVP direction.

The purpose of this brief is not to lock implementation details permanently. The purpose is to preserve:

- product identity
- core interaction philosophy
- recommendation philosophy
- economic constraints
- temporary MVP tradeoffs
- long-term strategic direction

## Core Concept

Tangent is a career discovery product that makes exploring jobs feel more like browsing Zillow or TikTok than using a traditional job board.

Instead of forcing users into keyword searches, filters, endless application portals, and long-form job evaluation, Tangent presents users with a fast, high-context stream of opportunities and continuously learns what kinds of work they are actually drawn toward.

The core insight:

> Most people are bad at allocating career attention.

Tangent helps users decide:

- what opportunities deserve attention
- which jobs are unusually high expected-value for them
- which companies they would never have otherwise discovered
- which opportunities are genuinely aligned vs superficially attractive

Tangent is not:

- a traditional job board
- an ATS
- a LinkedIn clone
- a recruiter workflow tool
- a search/filter-first product

Tangent is:

> a career attention allocation engine.

Tangent is not merely a job recommender. It is not optimizing for clicks, job-board engagement, or application volume. It is optimizing for productive career attention allocation under uncertainty: helping the user spend scarce attention on opportunities that are worth evaluating, worth learning from, or worth deliberately rejecting.

## Product Loops

Tangent has three interlocking loops.

### Inventory Loop

The Inventory Loop supplies enough real, usable jobs to make the product loop possible.

It includes:

- sourcing
- scraping
- hydration
- dedupe
- salary gating
- geography gating
- basic seniority and eligibility filtering

This loop is necessary infrastructure, but it is not the magic. Tangent should acquire enough high-quality inventory to test the feed and learning loops, while avoiding internet-scale ingestion for its own sake.

### Taste Loop

The Taste Loop learns and evolves the user's professional taste.

This is the core magic layer.

Tangent should learn not only what jobs the user likes, but which dimensions influence reactions. Career taste is not static; it is partially formed through exposure to concrete opportunities. The system should therefore treat reactions as both preference evidence and discovery evidence: the user may be learning what they want at the same time Tangent is learning what to show.

### Discretion Loop

The Discretion Loop decides which job deserves the user's attention next.

It depends heavily on the Taste Loop. It should choose jobs that are useful, not merely jobs that appear "best."

Useful jobs may be:

- aligned
- diagnostic
- horizon-expanding
- contrastive
- confidence-building
- trust-restoring
- assumption-testing

The showing layer is therefore a discretion policy, not just a ranking list.

## Product Principles

### Recommendation Quality Beats Breadth

Tangent does not need every job on earth.

The goal is not:

- maximum inventory
- exhaustive labor-market coverage
- scraping the internet endlessly

The goal is:

- high-quality open roles
- clear and information-rich opportunities
- fast candidate evaluation
- strong recommendation quality
- serendipitous discovery

Tangent should reduce vague listings, noisy search results, low-information job cards, repetitive keyword searching, and manual digging for quality opportunities.

### The Product Is Trying To Understand The User

Tangent is not primarily trying to classify jobs, optimize applications, or maximize recruiter outcomes.

The product is trying to:

> understand what opportunities genuinely resonate with this specific person.

This includes:

- taste
- ambition
- risk appetite
- attainability preferences
- autonomy preferences
- career trajectory preferences
- pace and intensity tolerance
- compensation sensitivity
- aspirational behavior
- confidence-adjusted preferences

## Taste Calibration Philosophy

The first version should start with weak guessed dimensions.

The taste taxonomy should be treated as an evolving hypothesis layer, not fixed truth. Dimensions are useful only insofar as they improve prediction, explanation, and discretion. If a dimension does not help Tangent predict reactions, explain recommendations, or choose better next jobs, it should be revised or removed.

The system should intermittently propose missing dimensions to test empirically later. Early versions should use deterministic, manual, and LLM-ready labels rather than neural networks. Because Tangent is initially a one-user product, neural-network sophistication is premature; the more important work is collecting clean, interpretable signal and learning which dimensions actually matter.

## Career Taste vs Exploration Style

Tangent should learn two related but distinct things.

### Career Taste

Career taste answers:

> What kinds of jobs and work resonate?

Examples:

- ownership
- ambiguity
- industry
- company stage
- prestige
- management
- advisory vs operating work
- mission
- compensation upside
- execution intensity

### Exploration Style

Exploration style answers:

> How does this user want to explore?

Some users may like weird adjacent roles, aspirational pushes, and horizon expansion. Others may prefer high-confidence, practical, tightly aligned roles. Neither mode is inherently better.

Tangent should learn how aggressively to explore and how much novelty, ambiguity, and contrast the user tolerates. This should influence the Discretion Loop separately from career taste itself.

## Session Health / Trust Health

Tangent must preserve user trust.

Bad recommendations do not merely fail; they reduce the user's willingness to provide signal. If the user rejects too many jobs too quickly, gives strongly negative feedback, repeatedly hides similar roles, or appears frustrated, Tangent should reduce exploration and shift toward safer, higher-confidence recommendations.

Session health should eventually influence the discretion policy:

- low trust should trigger trust repair
- medium trust should favor practical fit
- high trust can permit more exploration
- sparse data should favor calibration

The system must earn the right to keep exploring.

## Designed Calibration Sets

Initial jobs should not be random.

The first set should be the minimum number of jobs needed to launch the Taste Loop. These jobs should be intentionally varied to learn something, while keeping obvious threshold constraints fixed where possible:

- geography
- compensation floor
- basic seniority
- eligibility

Within those constraints, Tangent should deliberately vary meaningful dimensions. It should use contrastive selection where possible: similar jobs that differ on one major dimension, such as operating vs advisory, early-stage vs later-stage, or high ambiguity vs clearer scope.

The goal is not only to show good jobs. The goal is to generate high-information reactions.

### Fast Reactions Matter More Than Deep Search

Traditional job search assumes users want exhaustive filtering, precise search syntax, and manual sorting.

Tangent assumes:

- users often do not know what they want
- users discover preferences through exposure
- recommendation quality matters more than search quality

The experience should feel lightweight, fast, emotionally engaging, low-friction, and curiosity-driven.

It should not feel administrative, enterprise, or workflow-heavy.

### Jobs Must Be Hydrated Before Display

The feed experience breaks if:

- JDs load slowly
- details are missing
- cards feel shallow
- users repeatedly leave the app to evaluate jobs

Users should be able to make a reasonably informed reaction in seconds.

That means:

- important context must already exist locally
- jobs should already be hydrated before presentation
- reactions should instantly advance to the next item
- runtime JD loading should be minimized

Tangent is fundamentally a feed/recommendation product. Latency and interaction smoothness are critical.

## Finding vs Hydration vs Showing

### Finding Layer

The finding layer is a pragmatic workaround to cheaply discover companies with active hiring activity.

Its purpose is not to deeply understand jobs, rank jobs, or become the product.

Its purpose is simply:

> identify companies with active hiring activity.

Broad sources may be used here only to identify:

- company names
- rough hiring activity
- rough titles
- possible URLs

This layer should remain cheap, deterministic, low-compute, and low-token-cost.

No heavy AI reasoning should happen here.

### Hydration Layer

Once a company appears active, Tangent attempts to retrieve real full postings from supported official sources.

Initial ATS targets:

- Greenhouse
- Lever
- Ashby

Potential later additions:

- Workday
- ICIMS
- SmartRecruiters

The purpose of hydration is to retrieve:

- full descriptions
- canonical URLs
- structured metadata
- locally stored content

ATS hydration is a workaround for current source-quality problems, not the long-term product identity.

Tangent is not fundamentally an ATS-ingestion company.

### Showing Layer

The showing layer is the actual product loop.

It decides:

- what jobs deserve candidate attention
- what jobs help the system learn
- what jobs expand the user's horizon
- what jobs should be deprioritized
- what opportunities are genuinely worth time investment

This is where Tangent's long-term value lives.

## Threshold Constraints

Users may optionally specify threshold constraints.

These are not ordinary preferences. They are boundaries the system should strongly respect during recommendation and exploration.

Examples:

- geography
- remote requirements
- compensation floors
- industry exclusions
- work authorization constraints
- travel limitations

Threshold constraints should not necessarily be treated as permanently immutable. Human constraints are often contextual.

Example:

> "I will not leave NYC" may actually mean "I will not leave NYC for a normal opportunity."

The system should:

- strongly respect threshold constraints initially
- avoid violating them casually
- avoid undermining user trust
- remain aware that some constraints may become flexible in the presence of unusually compelling opportunities

Over time, Tangent may learn contextual flexibility through:

- repeated user reactions
- user overrides
- observed behavior
- aspirational patterns

Violating threshold constraints should require:

- high confidence
- strong recommendation justification
- clear evidence the opportunity may genuinely deserve attention

Threshold constraints should remain distinct from:

- learned preferences
- inferred taste
- exploration logic
- horizon expansion

## Reaction Philosophy

### Interest And Attainability Are Orthogonal

Users frequently suppress interest because of perceived attainability.

Examples:

- "I love this but would never get hired."
- "This is attainable but boring."
- "This is aspirational."
- "This is exciting but unrealistic."

Tangent should preserve the distinction between:

- interest
- attainability
- behavioral intent

This is likely foundational to the recommendation system.

### Intended Reaction Model

Conceptually, Tangent should preserve separate signals for interest, attainability / worth pursuing, and user verdict.

Interest:

- low
- medium
- high

Attainability / worth pursuing:

- low
- medium
- high

User verdict:

- skip
- save
- pursue immediately

However:

- the first MVP may simplify this interaction if friction becomes too high
- the conceptual distinction should still remain part of the long-term model

## Feed Philosophy

### Initial Learning Phase

The system likely begins with a small exploratory set of jobs, broad enough to generate meaningful signal and constrained only by threshold constraints and basic eligibility.

Potentially:

- around 10 exploratory jobs

The goal:

- rapidly learn user taste
- avoid overfitting too early
- collect dense signal quickly

### Progressive Feed Strategy

The system should not pretend to be highly personalized before it has signal.

Initially the feed should balance:

- eligible hydrated jobs
- sparse taste memory
- uncertainty / information gain
- novelty
- avoiding repetition
- threshold constraints

Over time the system should increasingly shift toward:

- high-confidence recommendation quality
- rewarding recommendations
- jobs worth serious user attention

The system must earn the right to continue exploratory recommendation behavior.

If recommendation quality drops too low:

- exploratory behavior should decrease
- safer/high-confidence recommendations should increase

### Exploration Layers

Over time the system may reintroduce:

- preference-learning jobs primarily intended to improve the model
- horizon-expansion jobs intended to broaden exposure, challenge assumptions, reveal adjacent career paths, and surface unexpected opportunities
- controlled randomness intended to preserve serendipity, avoid stagnation, and reduce filter bubbles

The weighting and sequencing of these systems remain open design questions.

## UI Philosophy

### UI Is Iterative

The MVP should optimize for:

- speed
- responsiveness
- clarity
- low cognitive load
- fluid interaction loops

The visual layer is expected to evolve heavily.

The product should avoid overcommitting early to rigid interaction paradigms, over-designed visual systems, or complicated gestures.

### Lightweight Multi-Card Navigation

A likely interaction model:

Card 1: Basics

- title
- company
- compensation if available
- location
- quick metadata
- short summary

Card 2: Full JD

- hydrated official job description

Card 3: Company Context

- company description
- stage/funding if available
- mission/context

Card 4: Tangent Vibe Check

- potential future AI-generated synthesis

Early versions should avoid expensive AI commentary. Low-quality AI summaries could damage trust, and this feature should not materially impact unit economics initially.

Early implementations may use placeholders, static metadata, deterministic summaries, and "coming soon" states.

## AI Usage Philosophy

### Separate Cheap Infrastructure Work From Expensive AI Work

Tangent should aggressively separate deterministic infrastructure work from expensive AI reasoning.

The system should avoid:

- embedding every discovered job
- summarizing every posting
- deep reasoning over low-quality inventory

### AI Should Only Run On High-Quality Candidates

Preferred pipeline:

1. Finding layer identifies active companies.
2. ATS resolution locates supported official postings.
3. Official JDs are hydrated locally.
4. Hard eligibility gates are applied.
5. Lightweight feed assembly occurs.
6. AI enrichment only runs on surviving candidates.

Hard eligibility gates mean things like:

- active posting
- usable JD
- non-duplicate
- geography constraints
- compensation floor when available
- explicit work authorization constraints

Hard eligibility gates should not silently become keyword search filters.

The system should preserve:

- unexpected opportunities
- adjacent paths
- serendipity

AI compute should focus on personalization, taste learning, fit reasoning, summarization, and recommendation quality, not internet-scale ingestion.

## Applications Are Not The Core Product Loop

Tangent is primarily about:

> finding opportunities worth caring about.

Applications are downstream.

The core loop is:

- discovery
- evaluation
- preference learning
- attention allocation

not:

- ATS workflow management
- recruiter tooling
- application automation

Application workflows may eventually exist as separate modules.

## MVP Philosophy

### Temporary Tradeoffs Must Be Explicit

Temporary shortcuts are acceptable if they help validate:

- interaction quality
- recommendation quality
- engagement loops
- feed behavior
- preference learning

However:

- temporary architecture decisions should be documented clearly
- MVP shortcuts should not silently become permanent assumptions

Examples:

- ATS-only hydration
- manually seeded companies
- simplified reaction models
- lightweight ranking heuristics

may all be acceptable MVP tradeoffs.

## MVP Success Condition

The MVP success condition is not merely:

- applications
- clicks
- session length

The deeper validation target is:

> "This is my favorite way to search for jobs."
