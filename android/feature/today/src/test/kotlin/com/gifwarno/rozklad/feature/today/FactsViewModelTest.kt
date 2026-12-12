package com.gifwarno.rozklad.feature.today

import com.gifwarno.rozklad.core.model.FunFact
import com.gifwarno.rozklad.core.testing.FakeFamilyRepository
import com.gifwarno.rozklad.core.testing.MainDispatcherRule
import com.gifwarno.rozklad.core.testing.TestData
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** Цікаві факти із сервера без повторів (прохання дитини 12.12), без мережі — вбудовані. */
class FactsViewModelTest {
    @get:Rule val main = MainDispatcherRule()

    private fun family(vararg ids: Int) = FakeFamilyRepository(TestData.familyData()).apply {
        facts = ids.map { FunFact(it, "Факт $it 🧪") }
    }

    @Test
    fun `факти із сервера, показані сервер дізнається з наступним запитом`() {
        val f = family(1, 2, 3, 4, 5)
        val vm = FactsViewModel(f)
        assertEquals("Факт 1 🧪", vm.fact.value)
        val seen = mutableListOf<String>(vm.fact.value)
        repeat(4) {
            vm.next()
            seen += vm.fact.value
        }
        assertEquals((1..5).map { "Факт $it 🧪" }, seen) // кожен по разу, без повторів
        assertTrue(f.factsSeen.flatten().containsAll(listOf(1, 2, 3)))
    }

    @Test
    fun `без мережі — вбудовані факти, «Ще факт» гортає далі`() {
        val f = family().apply { factsFail = true }
        val vm = FactsViewModel(f)
        val first = vm.fact.value
        assertTrue(first in FACTS)
        vm.next()
        assertNotEquals(first, vm.fact.value)
        assertTrue(vm.fact.value in FACTS)
    }

    @Test
    fun `факти на сервері скінчились — далі вбудовані`() {
        val vm = FactsViewModel(family(7))
        assertEquals("Факт 7 🧪", vm.fact.value)
        vm.next()
        assertTrue(vm.fact.value in FACTS)
    }
}
