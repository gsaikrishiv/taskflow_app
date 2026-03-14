/* ==============================
   TaskFlow — Application Logic
   ============================== */

(function () {
    'use strict';

    // ── Supabase Setup ─────────────────────────────────
    const supabaseUrl = 'https://oahicmfevsosrbnfuwxz.supabase.co';
    const supabaseKey = 'sb_publishable_o5kbxq3CoUVIA7gWmq6Fyg_GIB36IcW';
    const supabase = window.supabase.createClient(supabaseUrl, supabaseKey);

    // ── State ──────────────────────────────────────────
    let tasks = [];
    let currentFilter = 'all';
    let alarmQueue = [];
    let alarmAudioCtx = null;
    let alarmedIds = new Set();       // IDs that already fired their alarm this session
    const CHECK_INTERVAL = 10_000;    // check deadlines every 10 seconds

    // ── DOM refs ───────────────────────────────────────
    const $ = (sel) => document.querySelector(sel);
    const $$ = (sel) => document.querySelectorAll(sel);

    const taskForm       = $('#taskForm');
    const taskNameInput  = $('#taskName');
    const taskDescInput  = $('#taskDescription');
    const taskPrioInput  = $('#taskPriority');
    const taskDeadInput  = $('#taskDeadline');
    const addTaskBtn     = $('#addTaskBtn');
    const taskListEl     = $('#taskList');
    const emptyStateEl   = $('#emptyState');
    const filterTabEls   = $$('.filter-tab');
    const statCardEls    = $$('.stat-card');
    const timelineEl     = $('#timelineContainer');

    // Stats
    const statTotal     = $('#statTotal');
    const statActive    = $('#statActive');
    const statCompleted = $('#statCompleted');
    const statOverdue   = $('#statOverdue');

    // Edit modal
    const editModal     = $('#editModal');
    const editForm      = $('#editForm');
    const editIdInput   = $('#editTaskId');
    const editNameInput = $('#editName');
    const editDescInput = $('#editDescription');
    const editPrioInput = $('#editPriority');
    const editDeadInput = $('#editDeadline');
    const modalCloseBtn = $('#modalClose');

    // Alarm
    const alarmOverlay  = $('#alarmOverlay');
    const alarmTaskName = $('#alarmTaskName');
    const dismissBtn    = $('#dismissAlarm');

    // Delete confirmation
    const deleteModal      = $('#deleteModal');
    const deleteTaskNameEl = $('#deleteTaskName');
    const cancelDeleteBtn  = $('#cancelDelete');
    const confirmDeleteBtn = $('#confirmDelete');
    let pendingDeleteId    = null;

    // ── Supabase Data Fetching ─────────────────────────
    async function fetchTasks() {
        try {
            const { data, error } = await supabase
                .from('tasks')
                .select('*')
                .order('created_at', { ascending: false });
            
            if (error) throw error;
            tasks = data || [];
        } catch (error) {
            console.error('Error fetching tasks from Supabase:', error);
            tasks = [];
        }
    }

    // ── Date helpers ───────────────────────────────────
    function formatDeadline(iso) {
        const d = new Date(iso);
        if (isNaN(d.getTime())) {
            return { text: 'No deadline', full: 'N/A', overdue: false };
        }
        const now = new Date();
        const diff = d - now;
        const absDiff = Math.abs(diff);

        const mins  = Math.floor(absDiff / 60000);
        const hours = Math.floor(absDiff / 3600000);
        const days  = Math.floor(absDiff / 86400000);

        let relative = '';
        if (days > 0)       relative = `${days}d ${hours % 24}h`;
        else if (hours > 0) relative = `${hours}h ${mins % 60}m`;
        else                relative = `${mins}m`;

        const prefix = diff < 0 ? 'Overdue by' : 'Due in';
        const dateStr = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
        const timeStr = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

        return { text: `${prefix} ${relative}`, full: `${dateStr}, ${timeStr}`, overdue: diff < 0 };
    }

    function isOverdue(task) {
        const d = new Date(task.deadline);
        return !task.completed && !isNaN(d.getTime()) && d <= new Date();
    }

    // ── Render Stats ───────────────────────────────────
    function renderStats() {
        const total    = tasks.length;
        const completed = tasks.filter(t => t.completed).length;
        const overdue   = tasks.filter(t => isOverdue(t)).length;
        const active    = total - completed;

        animateNumber(statTotal, total);
        animateNumber(statActive, active);
        animateNumber(statCompleted, completed);
        animateNumber(statOverdue, overdue);
    }

    function animateNumber(el, target) {
        const current = parseInt(el.textContent) || 0;
        if (current === target) return;
        el.textContent = target;
        el.style.transform = 'scale(1.3)';
        el.style.transition = '0.25s';
        setTimeout(() => { el.style.transform = 'scale(1)'; }, 250);
    }

    // ── Render Task List ───────────────────────────────
    function renderTasks() {
        const filtered = tasks.filter(t => {
            if (currentFilter === 'active')    return !t.completed;
            if (currentFilter === 'completed') return t.completed;
            if (currentFilter === 'overdue')   return isOverdue(t);
            return true;
        });

        if (filtered.length === 0) {
            taskListEl.innerHTML = '';
            const msg = currentFilter === 'all'
                ? 'No tasks yet — add one above! 🎯'
                : `No ${currentFilter} tasks.`;
            taskListEl.innerHTML = `<p class="empty-state">${msg}</p>`;
            return;
        }

        // Sort: overdue first, then by deadline ascending
        filtered.sort((a, b) => {
            if (a.completed !== b.completed) return a.completed ? 1 : -1;
            const aOv = isOverdue(a), bOv = isOverdue(b);
            if (aOv !== bOv) return aOv ? -1 : 1;
            return new Date(a.deadline) - new Date(b.deadline);
        });

        taskListEl.innerHTML = filtered.map(task => {
            const dl = formatDeadline(task.deadline);
            const classes = [
                'task-card',
                task.completed ? 'completed' : '',
                !task.completed && dl.overdue ? 'overdue' : ''
            ].filter(Boolean).join(' ');

            return `
            <div class="${classes}" data-id="${task.id}">
                <div class="task-checkbox ${task.completed ? 'checked' : ''}"
                     onclick="window.__tf.toggle('${task.id}')" title="Toggle complete"></div>
                <div class="task-info">
                    <div class="task-name">${escapeHtml(task.name)}</div>
                    ${task.description ? `<div class="task-description">${escapeHtml(task.description)}</div>` : ''}
                    <div class="task-meta">
                        <span class="priority-badge ${task.priority}">${task.priority}</span>
                        <span class="task-deadline" title="${dl.full}">⏰ ${dl.text}</span>
                    </div>
                </div>
                <div class="task-actions">
                    <button class="action-btn" onclick="window.__tf.edit('${task.id}')" title="Edit">✏️</button>
                    <button class="action-btn delete" onclick="window.__tf.del('${task.id}')" title="Delete">🗑️</button>
                </div>
            </div>`;
        }).join('');
    }

    function escapeHtml(str) {
        const el = document.createElement('span');
        el.textContent = str;
        return el.innerHTML;
    }

    // ── Render Timeline ────────────────────────────────
    function renderTimeline() {
        const activeTasks = tasks.filter(t => !t.completed);

        if (activeTasks.length === 0) {
            timelineEl.innerHTML = '<p class="empty-state">Add a task to see your timeline!</p>';
            return;
        }

        // Determine range
        const now = Date.now();
        const deadlines = activeTasks.map(t => new Date(t.deadline).getTime());
        const min = Math.min(now, ...deadlines);
        const max = Math.max(now + 3600000, ...deadlines); // at least 1 hr window
        const range = max - min || 1;

        timelineEl.innerHTML = activeTasks
            .sort((a, b) => new Date(a.deadline) - new Date(b.deadline))
            .map(task => {
                const dl = new Date(task.deadline).getTime();
                const elapsed = ((now - min) / range) * 100;
                const taskPos = ((dl - min) / range) * 100;
                const width = Math.max(5, Math.min(taskPos, 100));
                const over = isOverdue(task);
                const dlF = formatDeadline(task.deadline);

                return `
                <div class="timeline-item">
                    <span class="timeline-label" title="${escapeHtml(task.name)}">${escapeHtml(task.name)}</span>
                    <div class="timeline-bar-wrapper">
                        <div class="timeline-bar priority-${task.priority} ${over ? 'overdue' : ''}"
                             style="width: ${width}%">
                            ${over ? '⚠️' : ''}
                        </div>
                    </div>
                    <span class="timeline-time">${dlF.full}</span>
                </div>`;
            }).join('');
    }

    // ── Full Render ────────────────────────────────────
    function render() {
        renderStats();
        renderTasks();
        renderTimeline();
    }

    // ── CRUD (Supabase) ────────────────────────────────
    async function addTask(name, description, priority, deadline) {
        try {
            const { data, error } = await supabase
                .from('tasks')
                .insert([{ name, description, priority, deadline }])
                .select();
            
            if (error) throw error;
            if (data && data.length > 0) {
                tasks.unshift(data[0]);
                render();
            }
        } catch (error) {
            console.error('Error adding task:', error);
        }
    }

    async function deleteTask(id) {
        // Optimistic UI update
        const previousTasks = [...tasks];
        tasks = tasks.filter(t => t.id !== id);
        alarmedIds.delete(id);
        render();

        try {
            const { error } = await supabase.from('tasks').delete().eq('id', id);
            if (error) throw error;
        } catch (error) {
            console.error('Error deleting task:', error);
            tasks = previousTasks; // rollback
            render();
        }
    }

    async function toggleComplete(id) {
        const task = tasks.find(t => t.id === id);
        if (!task) return;

        // Optimistic UI update
        task.completed = !task.completed;
        render();

        try {
            const { error } = await supabase
                .from('tasks')
                .update({ completed: task.completed })
                .eq('id', id);
            
            if (error) throw error;
        } catch (error) {
            console.error('Error toggling task:', error);
            task.completed = !task.completed; // rollback
            render();
        }
    }

    async function updateTask(id, updateData) {
        const task = tasks.find(t => t.id === id);
        if (!task) return;

        const previousData = { ...task };
        Object.assign(task, updateData);
        alarmedIds.delete(id); // reset alarm if deadline changed
        render();

        try {
            const { error } = await supabase
                .from('tasks')
                .update(updateData)
                .eq('id', id);
            
            if (error) throw error;
        } catch (error) {
            console.error('Error updating task:', error);
            Object.assign(task, previousData); // rollback
            render();
        }
    }

    // ── Edit Modal ─────────────────────────────────────
    function openEdit(id) {
        const task = tasks.find(t => t.id === id);
        if (!task) return;
        editIdInput.value   = task.id;
        editNameInput.value = task.name;
        editDescInput.value = task.description;
        editPrioInput.value = task.priority;
        // format deadline for datetime-local
        const d = new Date(task.deadline);
        const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
        editDeadInput.value = local;
        editModal.classList.add('open');
    }

    function closeEdit() {
        editModal.classList.remove('open');
    }

    // ── Alarm System ───────────────────────────────────
    function checkDeadlines() {
        const now = Date.now();
        tasks.forEach(task => {
            if (task.completed) return;
            if (alarmedIds.has(task.id)) return;
            const dl = new Date(task.deadline).getTime();
            // Fire alarm when deadline is reached (within a 30-second window)
            if (dl <= now && dl > now - 30000) {
                alarmedIds.add(task.id);
                triggerAlarm(task);
            }
            // Also fire if overdue by up to 5 minutes and not alarmed yet
            else if (dl <= now && dl > now - 300000 && !alarmedIds.has(task.id)) {
                alarmedIds.add(task.id);
                triggerAlarm(task);
            }
        });
    }

    function triggerAlarm(task) {
        // Show alarm overlay
        alarmTaskName.textContent = `"${task.name}" is due now!`;
        alarmOverlay.classList.add('active');

        // Play beep sound
        playBeep();

        // Browser notification
        if ('Notification' in window && Notification.permission === 'granted') {
            new Notification('⏰ TaskFlow — Deadline!', {
                body: `"${task.name}" is due now!`,
                icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y=".9em" font-size="80">⚡</text></svg>',
                tag: task.id
            });
        }

        // Re-render to update visual state
        render();
    }

    function playBeep() {
        try {
            if (!alarmAudioCtx) {
                alarmAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
            }
            const ctx = alarmAudioCtx;

            // Play a pleasant alarm chord: 3 quick beeps
            [0, 0.25, 0.5].forEach(delay => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.type = 'sine';
                osc.frequency.value = delay === 0.25 ? 880 : 660;
                gain.gain.setValueAtTime(0.3, ctx.currentTime + delay);
                gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delay + 0.2);
                osc.start(ctx.currentTime + delay);
                osc.stop(ctx.currentTime + delay + 0.25);
            });
        } catch {
            // Audio not available — visual alarm still works
        }
    }

    function dismissAlarmOverlay() {
        alarmOverlay.classList.remove('active');
    }

    // ── Request Notification Permission ────────────────
    function requestNotificationPermission() {
        if ('Notification' in window && Notification.permission === 'default') {
            Notification.requestPermission();
        }
    }

    // ── Event Listeners ────────────────────────────────
    // Add task
    taskForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        const name     = taskNameInput.value;
        const desc     = taskDescInput.value;
        const priority = taskPrioInput.value;
        const deadline = taskDeadInput.value;

        if (!name.trim() || !deadline) return;

        const originalBtnText = addTaskBtn.innerHTML;
        addTaskBtn.innerHTML = '⏳ Adding...';
        addTaskBtn.disabled = true;

        await addTask(name, desc, priority, deadline);

        addTaskBtn.innerHTML = originalBtnText;
        addTaskBtn.disabled = false;

        // Reset form
        taskForm.reset();
        taskPrioInput.value = 'medium';

        // Re-set default deadline to 1 hour from now
        setDefaultDeadline();

        // Request notification permission on first interaction
        requestNotificationPermission();
    });

    // Edit form submit
    editForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        const id = editIdInput.value;
        
        const btn = editForm.querySelector('button[type="submit"]');
        const originalText = btn.innerHTML;
        btn.innerHTML = '⏳ Saving...';
        btn.disabled = true;

        await updateTask(id, {
            name: editNameInput.value.trim(),
            description: editDescInput.value.trim(),
            priority: editPrioInput.value,
            deadline: editDeadInput.value
        });
        
        btn.innerHTML = originalText;
        btn.disabled = false;
        closeEdit();
    });

    // Close modal
    modalCloseBtn.addEventListener('click', closeEdit);
    editModal.addEventListener('click', function (e) {
        if (e.target === editModal) closeEdit();
    });

    // Dismiss alarm
    dismissBtn.addEventListener('click', dismissAlarmOverlay);

    // Delete confirmation modal
    confirmDeleteBtn.addEventListener('click', function () {
        if (pendingDeleteId) {
            deleteTask(pendingDeleteId);
            pendingDeleteId = null;
        }
        deleteModal.classList.remove('open');
    });

    cancelDeleteBtn.addEventListener('click', function () {
        pendingDeleteId = null;
        deleteModal.classList.remove('open');
    });

    deleteModal.addEventListener('click', function (e) {
        if (e.target === deleteModal) {
            pendingDeleteId = null;
            deleteModal.classList.remove('open');
        }
    });

    // Filter tabs
    filterTabEls.forEach(tab => {
        tab.addEventListener('click', function () {
            filterTabEls.forEach(t => t.classList.remove('active'));
            this.classList.add('active');
            currentFilter = this.dataset.filter;
            renderTasks();
        });
    });

    // Stat cards as filters
    statCardEls.forEach(card => {
        card.addEventListener('click', function () {
            const filterToApply = this.dataset.filter;
            currentFilter = filterToApply;
            
            // Sync filter tabs UI
            filterTabEls.forEach(t => {
                t.classList.remove('active');
                if (t.dataset.filter === filterToApply) {
                    t.classList.add('active');
                }
            });
            
            renderTasks();
            
            // Scroll to task list on all devices
            $('#taskListSection').scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
            closeEdit();
            dismissAlarmOverlay();
            pendingDeleteId = null;
            deleteModal.classList.remove('open');
        }
    });

    // ── Global API (for inline onclick handlers) ──────
    window.__tf = {
        toggle: toggleComplete,
        edit: openEdit,
        del: function (id) {
            const task = tasks.find(t => t.id === id);
            if (!task) return;
            pendingDeleteId = id;
            deleteTaskNameEl.textContent = `"${task.name}"`;
            deleteModal.classList.add('open');
        }
    };

    // ── Helper: set default deadline ────────────────────
    function setDefaultDeadline() {
        const defaultDeadline = new Date(Date.now() + 3600000);
        const local = new Date(defaultDeadline.getTime() - defaultDeadline.getTimezoneOffset() * 60000)
            .toISOString().slice(0, 16);
        taskDeadInput.value = local;
    }

    // ── Initialize ─────────────────────────────────────
    async function init() {
        setDefaultDeadline();
        
        // Show loading state briefly
        taskListEl.innerHTML = '<p class="empty-state">Loading tasks securely... ⏳</p>';
        
        // Fetch tasks initially from Supabase
        await fetchTasks();
        render();

        // Start alarm checker
        setInterval(checkDeadlines, CHECK_INTERVAL);
        // Also check immediately
        checkDeadlines();

        // Re-render every minute to update relative times
        setInterval(render, 60000);

        // Request notification permission
        requestNotificationPermission();
    }

    init();
})();
