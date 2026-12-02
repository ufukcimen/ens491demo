# Mini Kanban

I want a small task board that I can run on my own computer, something like a very simple Trello.

## What it should do

- I can have several **boards** (for example "Thesis" and "Home"). I can create a board, rename it, delete it, and see the list of my boards.
- Each board has **columns** such as "To do", "Doing" and "Done". I can add a column, rename it and delete it. A new board starts with those three columns.
- Each column holds **cards**. A card has a title and an optional longer description. I can add a card to a column, edit it and delete it.
- I can **drag a card** from one column to another, and move it up or down inside a column. When I reload the page the card is still where I left it.
- Everything is saved in a **local database** on my computer, so my boards are still there after I close and reopen the app.
- The web page talks to a small **API** on the same computer (create, read, update and delete for boards, columns and cards, plus moving a card).

## How it should be built

- One command installs it and one command starts it. No login, no accounts; it is only for me.
- A web page in the browser plus a small server. Please use JavaScript on Node.js with SQLite for the database, and keep the number of dependencies small.
- It should have automated tests for the API and for the card-moving logic, and one command that runs all checks.

## Not needed

- No user accounts, sharing, or real-time collaboration.
- No mobile app.
- No due dates, labels, attachments or comments on cards.
