package com.gifwarno.rozklad.feature.today

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.gifwarno.rozklad.core.data.repository.FamilyRepository
import com.gifwarno.rozklad.core.model.FunFact
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlin.random.Random
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * «Цікавий факт» — 1:1 з вебом (src/views/facts.ts). Факти беремо із сервера (school_facts_next): там їх сотні,
 * і сервер памʼятає, що вже показано, тож повторів немає. Показані передаємо з наступним запитом.
 * Без мережі — вбудований список [FACTS], тож картка ніколи не порожня.
 */
@HiltViewModel
class FactsViewModel @Inject constructor(private val families: FamilyRepository) : ViewModel() {
    private var localIndex = Random.nextInt(FACTS.size)
    private val _fact = MutableStateFlow(FACTS[localIndex])
    val fact: StateFlow<String> = _fact.asStateFlow()

    private val queue = ArrayDeque<FunFact>()
    private val shown = mutableListOf<Int>()
    private var currentId: Int? = null
    private val lock = Mutex()

    init {
        // Перший факт — одразу із сервера; поки він їде (чи без мережі) видно вбудований.
        viewModelScope.launch { lock.withLock { if (refill()) take() } }
    }

    /** «Ще факт»: наступний із сервера, а якщо його немає — з вбудованого списку. */
    fun next() {
        viewModelScope.launch {
            lock.withLock {
                if (queue.isEmpty()) refill()
                if (!take()) {
                    currentId = null
                    localIndex = (localIndex + 1) % FACTS.size
                    _fact.value = FACTS[localIndex]
                }
            }
        }
    }

    private suspend fun take(): Boolean {
        val f = queue.removeFirstOrNull() ?: return false
        currentId = f.id
        shown += f.id
        _fact.value = f.text
        if (queue.size < REFILL_AT) refill()
        return true
    }

    private suspend fun refill(): Boolean {
        val sent = shown.toList()
        return families.factsNext(sent).fold(
            onSuccess = { list ->
                shown.removeAll(sent.toSet())
                val have = queue.map { it.id }.toSet() + listOfNotNull(currentId)
                queue.addAll(list.filter { it.id !in have })
                true
            },
            onFailure = { false },
        )
    }

    private companion object {
        const val REFILL_AT = 3
    }
}
